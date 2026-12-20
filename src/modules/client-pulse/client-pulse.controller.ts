import crypto from 'crypto';
import { Request, Response } from 'express';
import { db } from '../../config/db';
import { logAudit } from '../../utils/auditLogger';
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
 const [items,stateRes,waiting]=await Promise.all([
  db.query(`SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE state IN ('RESOLVED','CLOSED'))::int AS completed FROM work_items WHERE project_id=$1 AND ($2::uuid IS NULL OR sprint_id=$2)`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT state AS name,COUNT(*)::int AS count FROM work_items WHERE project_id=$1 AND ($2::uuid IS NULL OR sprint_id=$2) GROUP BY state`,[link.project_id,sprint?.id||null]),
  db.query(`SELECT backlog_order,title,waiting_client_reason,waiting_client_since FROM work_items WHERE project_id=$1 AND is_waiting_client=TRUE AND ($2::uuid IS NULL OR sprint_id=$2) ORDER BY waiting_client_since DESC`,[link.project_id,sprint?.id||null]),
 ]);
 const total=items.rows[0]?.total||0,completed=items.rows[0]?.completed||0;
 return res.json({project:{name:link.project_name},sprint,progress:{total,completed,percentage:total?Math.round(completed/total*100):0},by_state:stateRes.rows,waiting_for_client:waiting.rows.map(r=>({backlog_order:r.backlog_order,title:r.title,reason:r.waiting_client_reason,since:r.waiting_client_since}))});
}
