// Every request reaches the backend over a unix socket, whose connections have no remote address: Node/Bun give
// req.socket.remoteAddress undefined, and so does fastify's request.ip. Misskey stores request.ip in NOT NULL columns
// (the sign-in history: every sign-in failed to record with an unhandled rejection) and hashes it for rate limits.
// The client is always this machine's app window, so the connection is marked as coming from 127.0.0.1, before
// Misskey's own handlers see the request.
import type { EventEmitter } from 'node:events';

export const LOCAL_ADDRESS = '127.0.0.1';

interface WithSocket { socket?: { remoteAddress?: string } | null }

export function markLocal(req: WithSocket): void {
	const socket = req.socket;
	if (!socket || socket.remoteAddress != null) return;
	Object.defineProperty(socket, 'remoteAddress', { configurable: true, enumerable: true, value: LOCAL_ADDRESS });
}

// Runs markLocal ahead of every other listener of the server's requests and WebSocket upgrades.
export function markLocalClients(server: EventEmitter): void {
	server.prependListener('request', markLocal);
	server.prependListener('upgrade', markLocal);
}
