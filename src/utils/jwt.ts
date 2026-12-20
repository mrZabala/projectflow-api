import jwt from 'jsonwebtoken';
import { AccessLevel, AccountType } from '../constants/enums';

export interface AuthPayload {
  sub: string;
  email: string;
  account_type: AccountType;
  company_id: string | null;
  access_level: AccessLevel;
  must_change_password: boolean;
}

export function signAccessToken(payload: AuthPayload): string {
  return jwt.sign(payload, process.env.JWT_SECRET!, {
    expiresIn: (process.env.JWT_EXPIRES_IN || '15m') as jwt.SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): AuthPayload {
  return jwt.verify(token, process.env.JWT_SECRET!) as AuthPayload;
}

export function signRefreshToken(userId: string): string {
  return jwt.sign({ sub: userId }, process.env.REFRESH_SECRET!, {
    expiresIn: `${Number(process.env.REFRESH_EXPIRES_DAYS || 7)}d`,
  });
}

export function verifyRefreshToken(token: string): { sub: string } {
  return jwt.verify(token, process.env.REFRESH_SECRET!) as { sub: string };
}
