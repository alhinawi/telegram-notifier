/**
 * Minimal in-process Telegram Bot API mock.
 * Enough of the surface to exercise the notifier and the daemon without a
 * real bot token: getMe, getUpdates, sendMessage, editMessageText,
 * answerCallbackQuery, setMyCommands.
 */

const http = require("http");

function createMockTelegram() {
	const state = {
		calls: [],
		updates: [],
		nextUpdateId: 1,
		failures: [],
		me: {
			id: 42,
			is_bot: true,
			first_name: "Test Bot",
			username: "test_bot",
		},
	};

	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			const method = String(req.url || "")
				.split("/")
				.pop();
			let payload = {};
			try {
				payload = JSON.parse(body || "{}");
			} catch {
				payload = {};
			}

			state.calls.push({ method, payload, at: Date.now() });

			const failure = state.failures.find(
				(f) => f.method === method && f.times > 0,
			);
			if (failure) {
				failure.times -= 1;
				res.writeHead(failure.status || 400, {
					"Content-Type": "application/json",
				});
				res.end(
					JSON.stringify({
						ok: false,
						error_code: failure.status || 400,
						description: failure.description,
					}),
				);
				return;
			}

			const ok = (result) => {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true, result }));
			};

			switch (method) {
				case "getMe":
					return ok(state.me);
				case "getUpdates": {
					const pending = state.updates.splice(0, state.updates.length);
					if (pending.length > 0) return ok(pending);
					return setTimeout(() => ok([]), 50);
				}
				case "sendMessage":
					return ok({
						message_id: state.calls.length,
						date: Math.floor(Date.now() / 1000),
						chat: { id: payload.chat_id },
						text: payload.text,
					});
				case "editMessageText":
					return ok({
						message_id: payload.message_id,
						chat: { id: payload.chat_id },
						text: payload.text,
					});
				case "answerCallbackQuery":
				case "setMyCommands":
				case "deleteWebhook":
					return ok(true);
				default:
					return ok(true);
			}
		});
	});

	return {
		state,
		start() {
			return new Promise((resolve) => {
				server.listen(0, "127.0.0.1", () => {
					const { port } = server.address();
					this.base = `http://127.0.0.1:${port}`;
					resolve(this.base);
				});
			});
		},
		stop() {
			return new Promise((resolve) => server.close(resolve));
		},
		pushUpdate(update) {
			state.updates.push({ update_id: state.nextUpdateId++, ...update });
		},
		pushMessage(text, chatId) {
			this.pushUpdate({
				message: {
					message_id: state.nextUpdateId,
					date: Math.floor(Date.now() / 1000),
					chat: { id: Number(chatId), type: "private" },
					from: { id: Number(chatId), first_name: "Tester" },
					text,
				},
			});
		},
		pushCallback(data, chatId, messageId = 1) {
			this.pushUpdate({
				callback_query: {
					id: `cb-${state.nextUpdateId}`,
					from: { id: Number(chatId), first_name: "Tester" },
					data,
					message: {
						message_id: messageId,
						chat: { id: Number(chatId), type: "private" },
						text: "previous",
					},
				},
			});
		},
		failNext(method, options = {}) {
			state.failures.push({
				method,
				times: options.times || 1,
				status: options.status || 400,
				description: options.description || "Bad Request: mock failure",
			});
		},
		callsFor(method) {
			return state.calls.filter((c) => c.method === method);
		},
		clearCalls() {
			state.calls.length = 0;
		},
	};
}

async function waitFor(predicate, { timeoutMs = 8000, intervalMs = 25 } = {}) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = predicate();
		if (value) return value;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	return null;
}

module.exports = { createMockTelegram, waitFor };
