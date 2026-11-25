import type { RequestHandler } from './$types';

/**
 * Liveness probe (E1.7).
 *
 * Answers "is the process up and able to serve HTTP?" — nothing more. It does
 * NOT touch the database, Redis or any dependency, so a dependency outage never
 * marks the process dead (which would trigger a pointless restart loop).
 * Orchestrators use this to decide whether to RESTART the container; use
 * `/api/ready` to decide whether to ROUTE traffic.
 */
export const GET: RequestHandler = async () => {
	return Response.json({ status: 'alive', timestamp: new Date().toISOString() });
};
