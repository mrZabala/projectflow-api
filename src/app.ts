import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { swaggerDocument } from './config/swagger';
import authRoutes from './modules/auth/auth.routes';
import backofficeRoutes from './modules/backoffice/backoffice.routes';
import companiesRoutes from './modules/companies/companies.routes';
import { gitWebhookRouter } from './modules/integrations/integrations.routes';
import { errorHandler } from './middlewares/error.middleware';
import { getPublicPulse } from './modules/client-pulse/client-pulse.controller';
import { asyncHandler } from './utils/asyncHandler';

export const app = express();

app.set('trust proxy', 1);
app.set('etag', 'weak');
app.use(helmet());
app.use(compression());
const allowedFrontendOrigins = new Set([process.env.FRONTEND_URL || 'http://localhost:5173']);
if (process.env.NODE_ENV !== 'production') {
  allowedFrontendOrigins.add('http://localhost:5173');
  allowedFrontendOrigins.add('http://localhost:5174');
}
app.use(
  cors({
    origin: (origin, callback) =>
      callback(null, !origin || allowedFrontendOrigins.has(origin)),
    credentials: true,
  })
);
app.use(
  express.json({
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(cookieParser());

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { message: 'Demasiados intentos. Intenta de nuevo en 15 minutos.' },
});

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/backoffice', backofficeRoutes);
app.use('/api/companies', companiesRoutes);
app.use('/api/webhooks/git', gitWebhookRouter);
app.get('/api/public/pulse/:token', asyncHandler(getPublicPulse));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.use(errorHandler);
