import { Request, Response, NextFunction } from 'express';

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  console.error('❌ Error:', err);
  if (err?.code === '23505') {
    return res.status(409).json({ message: 'Ya existe un registro con ese correo o identificador.' });
  }
  if (err?.code === '22P02') {
    return res.status(400).json({ message: 'Identificador con formato inválido.' });
  }
  const status = err?.status || 500;
  const isProd = process.env.NODE_ENV === 'production';
  const message =
    status >= 500 && isProd
      ? 'Error interno del servidor'
      : err?.message || 'Error interno del servidor';
  res.status(status).json({ message });
}
