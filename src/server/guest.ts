import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

const secret = process.env.VIBEVOTE_SESSION_SECRET || randomBytes(32);

function signature(token: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}

export function guestId(req: Request, res: Response): string {
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)vv_guest=([a-f0-9]{64})\.([a-f0-9]{64})(?:;|$)/);
  let token = cookie?.[1];
  const signed = cookie?.[2];
  if (!token || !signed || !timingSafeEqual(Buffer.from(signature(token)), Buffer.from(signed))) {
    token = randomBytes(32).toString('hex');
    res.cookie('vv_guest', `${token}.${signature(token)}`, {
      httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/api',
    });
  }
  return createHash('sha256').update(token).digest('hex');
}
