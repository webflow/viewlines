// A minimal Chrome DevTools Protocol client over Node 22's global WebSocket. No dependencies.
export class CDP {
	static async connect(wsUrl) {
		const ws = new WebSocket(wsUrl);
		await new Promise((resolve, reject) => {
			ws.addEventListener('open', resolve, { once: true });
			ws.addEventListener('error', reject, { once: true });
		});
		return new CDP(ws);
	}

	constructor(ws) {
		this.ws = ws;
		this.nextId = 1;
		this.pending = new Map();
		this.listeners = new Set();
		ws.addEventListener('message', (ev) => {
			const msg = JSON.parse(
				typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()
			);
			if (msg.id && this.pending.has(msg.id)) {
				const { resolve, reject, method } = this.pending.get(msg.id);
				this.pending.delete(msg.id);
				if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
				else resolve(msg.result);
				return;
			}
			for (const l of [...this.listeners]) l(msg);
		});
		ws.addEventListener('close', () => {
			for (const { reject, method } of this.pending.values())
				reject(new Error(`${method}: socket closed`));
			this.pending.clear();
		});
	}

	send(method, params = {}, sessionId) {
		if (this.ws.readyState !== WebSocket.OPEN)
			return Promise.reject(new Error(`${method}: socket closed`));
		const id = this.nextId++;
		const msg = { id, method, params };
		if (sessionId) msg.sessionId = sessionId;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject, method });
			this.ws.send(JSON.stringify(msg));
		});
	}

	/** Calls fn(params) for every event with this method (and session, if given). Returns an unsubscribe. */
	on(method, fn, sessionId) {
		const l = (msg) => {
			if (msg.method === method && (!sessionId || msg.sessionId === sessionId)) fn(msg.params, msg);
		};
		this.listeners.add(l);
		return () => this.listeners.delete(l);
	}

	close() {
		this.ws.close();
	}
}

/** Evaluates an expression in a page session and returns its value. */
export async function evaluate(cdp, sessionId, expression) {
	const r = await cdp.send(
		'Runtime.evaluate',
		{ expression, returnByValue: true, awaitPromise: true },
		sessionId
	);
	if (r.exceptionDetails) {
		const why = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
		throw new Error(`evaluate failed: ${why}`);
	}
	return r.result.value;
}
