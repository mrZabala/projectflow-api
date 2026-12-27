import crypto from 'crypto';
import { Request, Response } from 'express';
import { db } from '../../config/db';
import { logAudit } from '../../utils/auditLogger';
import { createNotification } from '../../utils/notificationLogger';
import { emitToCompany } from '../../utils/realtimeHub';
import { AuditSeverity } from '../../constants/enums';

function hashToken(token:string){return crypto.createHash('sha256').update(token).digest('hex');}

export async function createPulseLink(req:Request,res:Response){
 const {companyId,projectId}=req.params;
 const {label,expires_at}=req.body as {label:string;expires_at:string};
 if(!label?.trim()||!expires_at||Number.isNaN(Date.parse(expires_at))) return res.status(400).json({message:'Etiqueta y fecha de expiración válidas son requeridas.'});
 const token=crypto.randomBytes(32).toString('hex');
 const {rows}=await db.query(
 `INSERT INTO client_pulse_links(company_id,project_id,token_hash,label,expires_at,created_by)
  VALUES($1,$2,$3,$4,$5,$6) RETURNING id,project_id,label,expires_at,is_active,created_at`,
 [companyId,projectId,hashToken(token),label.trim(),expires_at,req.user!.sub]);
 await logAudit(db,req,{companyId,projectId,action:'CLIENT_PULSE_LINK_CREATED',entityType:'CLIENT_PULSE_LINK',entityId:rows[0].id,severity:AuditSeverity.WARNING,before:null,after:{label:rows[0].label,expires_at:rows[0].expires_at}});
 const publicUrl=`${process.env.FRONTEND_URL||'http://localhost:5173'}/pulse/${token}`;
 return res.status(201).json({message:'Enlace creado. Guárdelo ahora; no podrá mostrarse de nuevo.',data:rows[0],url:publicUrl,token});
}
export async function listPulseLinks(req:Request,res:Response){
 const {companyId,projectId}=req.params;
 const {rows}=await db.query(
  `SELECT id,label,expires_at,is_active,(expires_at<=NOW()) AS is_expired,created_at
   FROM client_pulse_links WHERE company_id=$1 AND project_id=$2 ORDER BY created_at DESC`,
  [companyId,projectId]
 );
 return res.json({data:rows});
}
export async function revokePulseLink(req:Request,res:Response){
 const {companyId,projectId,linkId}=req.params;
 const {rows}=await db.query(`UPDATE client_pulse_links SET is_active=FALSE WHERE id=$1 AND company_id=$2 AND project_id=$3 RETURNING id`,[linkId,companyId,projectId]);
 if(!rows.length)return res.status(404).json({message:'Enlace no encontrado.'});
 await logAudit(db,req,{companyId,projectId,action:'CLIENT_PULSE_LINK_REVOKED',entityType:'CLIENT_PULSE_LINK',entityId:linkId,severity:AuditSeverity.WARNING});
 return res.json({message:'Enlace revocado.'});
}
export async function renewPulseLinkToken(req:Request,res:Response){
 const {companyId,projectId,linkId}=req.params;
 const token=crypto.randomBytes(32).toString('hex');
 const {rows}=await db.query(
  `UPDATE client_pulse_links SET token_hash=$1
   WHERE id=$2 AND company_id=$3 AND project_id=$4 AND is_active=TRUE AND expires_at>NOW()
   RETURNING id,label`,
  [hashToken(token),linkId,companyId,projectId]
 );
 if(!rows.length)return res.status(404).json({message:'Enlace no encontrado, revocado o expirado.'});
 await logAudit(db,req,{companyId,projectId,action:'CLIENT_PULSE_LINK_TOKEN_ROTATED',entityType:'CLIENT_PULSE_LINK',entityId:linkId,severity:AuditSeverity.WARNING});
 return res.json({message:'Token renovado. El enlace anterior dejó de funcionar.',url:`${process.env.FRONTEND_URL||'http://localhost:5173'}/pulse/${token}`});
}
export async function getPublicPulse(req:Request,res:Response){
 const token=String(req.params.token||'');
 if(!token)return res.status(404).json({message:'Enlace inválido.'});
 const linkRes=await db.query(
  `SELECT l.*, p.name AS project_name
   FROM client_pulse_links l
   JOIN projects p ON p.id=l.project_id AND p.company_id=l.company_id
   WHERE l.token_hash=$1 AND l.is_active=TRUE AND l.expires_at>NOW()`,
  [hashToken(token)]
 );
 if(!linkRes.rows.length)return res.status(404).json({message:'Enlace inválido o expirado.'});
 const link=linkRes.rows[0];
 const sprintRes=await db.query(`SELECT id,name,start_date,end_date,status FROM sprints WHERE project_id=$1 AND status='ACTIVE' ORDER BY start_date DESC LIMIT 1`,[link.project_id]);
 const sprint=sprintRes.rows[0]||null;
 const [items,stateRes,waiting,deliverables,feedbackRes]=await Promise.all([
  db.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE state IN ('RESOLVED','CLOSED'))::int AS completed FROM work_items WHERE project_id=$1 AND ($2::uuid IS NULL OR sprint_id=$2)`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT state AS name,COUNT(*)::int AS count FROM work_items WHERE project_id=$1 AND ($2::uuid IS NULL OR sprint_id=$2) GROUP BY state`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT id,backlog_order,title,waiting_client_reason,waiting_client_since FROM work_items WHERE project_id=$1 AND is_waiting_client=TRUE AND ($2::uuid IS NULL OR sprint_id=$2) ORDER BY waiting_client_since DESC`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT wi.id,wi.backlog_order,wi.title,wi.type,wi.state,wi.completed_at,
   EXISTS(SELECT 1 FROM client_pulse_feedback f WHERE f.work_item_id=wi.id AND f.action_type='APPROVE') AS is_approved
   FROM work_items wi WHERE wi.project_id=$1 AND wi.state IN ('RESOLVED','CLOSED') AND ($2::uuid IS NULL OR wi.sprint_id=$2)
   ORDER BY wi.completed_at DESC NULLS LAST LIMIT 20`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT id,work_item_id,client_name,action_type,message,created_at FROM client_pulse_feedback WHERE project_id=$1 ORDER BY created_at DESC LIMIT 20`,[link.project_id]),
 ]);
 const total=items.rows[0]?.total||0,completed=items.rows[0]?.completed||0;
 return res.json({
  project:{name:link.project_name},
  sprint,
  progress:{total,completed,percentage:total?Math.round(completed/total*100):0},
  by_state:stateRes.rows,
  waiting_for_client:waiting.rows.map(r=>({id:r.id,backlog_order:r.backlog_order,title:r.title,reason:r.waiting_client_reason,since:r.waiting_client_since})),
  deliverables:deliverables.rows,
  recent_feedback:feedbackRes.rows,
 });
}

export async function respondPublicPulse(req:Request,res:Response){
 const token=String(req.params.token||'');
 if(!token)return res.status(404).json({message:'Enlace inválido.'});
 const linkRes=await db.query(
  `SELECT l.*, p.name AS project_name, c.owner_id
   FROM client_pulse_links l
   JOIN projects p ON p.id=l.project_id AND p.company_id=l.company_id
   JOIN companies c ON c.id=l.company_id
   WHERE l.token_hash=$1 AND l.is_active=TRUE AND l.expires_at>NOW()`,
  [hashToken(token)]
 );
 if(!linkRes.rows.length)return res.status(404).json({message:'Enlace inválido o expirado.'});
 const link=linkRes.rows[0];

 const {work_item_id,client_name,action_type,message}=req.body as {
  work_item_id?:string;client_name?:string;action_type?:string;message?:string;
 };
 const safeName=(client_name||'Cliente').trim().slice(0,150)||'Cliente';
 const safeAction=['APPROVE','UNBLOCK','COMMENT'].includes(String(action_type||'').toUpperCase())
  ? String(action_type).toUpperCase()
  : 'COMMENT';
 const safeMessage=(message||'').trim().slice(0,2000);

 if(safeAction==='COMMENT' && !safeMessage){
  return res.status(400).json({message:'Escribe un comentario antes de enviar.'});
 }

 let assigneeId:string|null=null;
 let itemTitle='';
 if(work_item_id){
  const itemRes=await db.query(
   `SELECT id,title,assigned_to FROM work_items WHERE id=$1 AND project_id=$2 AND company_id=$3`,
   [work_item_id,link.project_id,link.company_id]
  );
  if(!itemRes.rows.length)return res.status(404).json({message:'Tarea no encontrada en este proyecto.'});
  assigneeId=itemRes.rows[0].assigned_to;
  itemTitle=itemRes.rows[0].title;

  if(safeAction==='UNBLOCK'){
   await db.query(
    `UPDATE work_items SET is_waiting_client=FALSE, waiting_client_reason=NULL, waiting_client_since=NULL, updated_at=NOW()
     WHERE id=$1 AND project_id=$2`,
    [work_item_id,link.project_id]
   );
  }
 }

 const {rows}=await db.query(
  `INSERT INTO client_pulse_feedback (company_id,project_id,work_item_id,pulse_link_id,client_name,action_type,message)
   VALUES ($1,$2,$3,$4,$5,$6,$7)
   RETURNING id,work_item_id,client_name,action_type,message,created_at`,
  [link.company_id,link.project_id,work_item_id||null,link.id,safeName,safeAction,safeMessage||null]
 );

 const notifyTarget=assigneeId||link.owner_id;
 if(notifyTarget){
  const actionLabel=safeAction==='APPROVE'?'aprobó un entregable':safeAction==='UNBLOCK'?'desbloqueó una tarea en espera':'dejó un comentario';
  await createNotification({
   companyId:link.company_id,
   projectId:link.project_id,
   userId:notifyTarget,
   type:'CLIENT_PULSE_FEEDBACK',
   title:`Client Pulse: ${safeName} ${actionLabel}`,
   message:itemTitle ? `${itemTitle}${safeMessage ? ` — "${safeMessage}"` : ''}` : safeMessage || link.project_name,
   entityType:work_item_id?'WORK_ITEM':'PROJECT',
   entityId:work_item_id||link.project_id,
  });
 }
 emitToCompany(link.company_id,'board_updated',{projectId:link.project_id,itemId:work_item_id||null,action:`pulse_${safeAction.toLowerCase()}`});
 return res.status(201).json({message:'Respuesta registrada correctamente.',data:rows[0]});
}
