import { Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from '../../config';

export function applySecurityMiddleware(app: Express): void {
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          mediaSrc: ["'self'", 'blob:', 'data:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          imgSrc: ["'self'", 'data:', 'blob:']
        }
      },
      crossOriginEmbedderPolicy: false
    })
  );

  if (config.allowedOrigins.length > 0) {
    app.use(
      cors({
        origin: (origin, cb) => {
          if (!origin || config.allowedOrigins.includes(origin)) {
            cb(null, true);
          } else {
            cb(new Error('Origin not allowed by CORS'));
          }
        },
        credentials: true
      })
    );
  }

  app.use(cookieParser());
}
