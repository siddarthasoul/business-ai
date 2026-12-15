import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { pool } from '../../db/pool.js';
import { ApiError } from '../../utils/api-error.js';

export interface ServiceIdentity {
  credentialId: string;
  knowledgeSpaceId: string;
  knowledgeSpaceSlug: 'portfolio' | 'inkline';
  credentialName: string;
}

declare global {
  namespace Express {
    interface Request {
      serviceIdentity?: ServiceIdentity;
    }
  }
}

export const requireServiceAuth: RequestHandler = async (
  req: Request,
  _res,
  next,
) => {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith('Bearer ')) {
    throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Valid service credentials are required');
  }

  const secret = authorization.slice(7).trim();

  if (!/^ba_live_[A-Za-z0-9_-]{40,}$/.test(secret)) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid service credentials');
  }

  const secretHash = createHash('sha256').update(secret).digest('hex');

  const result = await pool.query<{
    credential_id: string;
    knowledge_space_id: string;
    slug: 'portfolio' | 'inkline';
    credential_name: string;
  }>(
    `
      SELECT
        credential.id AS credential_id,
        credential.knowledge_space_id,
        space.slug,
        credential.name AS credential_name
      FROM service_credentials AS credential
      JOIN knowledge_spaces AS space
        ON space.id = credential.knowledge_space_id
      WHERE credential.secret_hash = $1
        AND credential.status = 'active'
        AND credential.revoked_at IS NULL
        AND (credential.expires_at IS NULL OR credential.expires_at > NOW())
        AND space.status = 'active'
      LIMIT 1
    `,
    [secretHash],
  );

  const credential = result.rows[0];

  if (!credential) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid service credentials');
  }

  if (credential.slug !== 'portfolio' && credential.slug !== 'inkline') {
    throw new ApiError(403, 'KNOWLEDGE_SPACE_FORBIDDEN', 'Knowledge space is not permitted');
  }

  req.serviceIdentity = {
    credentialId: credential.credential_id,
    knowledgeSpaceId: credential.knowledge_space_id,
    knowledgeSpaceSlug: credential.slug,
    credentialName: credential.credential_name,
  };

  await pool.query(
    'UPDATE service_credentials SET last_used_at = NOW() WHERE id = $1',
    [credential.credential_id],
  );

  next();
};
