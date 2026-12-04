const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createMockTelegram, waitFor } = require("./mock-telegram");

const ROOT = path.join(__dirname, "..");
const LISTENER = path.join(ROOT, "scripts", "listener.js");
const ECHO = path.join(__dirname, "fixtures", "echo-agent.js");
const SLOW = path.join(__dirname, "fixtures", "slow-agent.js");

/**
 * Start one daemon against its own mock Bot API, so tests never race each
 * other for updates.
 */
async function startDaemon(options = {}) {
	const chat = options.chat || 777;
	const mock = createMockTelegram();
	const base = await mock.start();
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "tg-home-"));
	const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-work-"));
	const echoOut = path.join(home, "echo-args.json");

	const child = spawn(process.execPath, [LISTENER], {
		cwd: workdir,
		env: {
			PATH: process.env.PATH,
			HOME: home,
			TELEGRAM_API_BASE: base,
			TELEGRAM_BOT_TOKEN: "123456:test-token",
			TELEGRAM_CHAT_ID: String(chat),
			NOTIFICATION_LANGUAGE: options.language || "en",
			AI_AGENT_CLI:
				options.agentCli === undefined
					? `${process.execPath} ${ECHO}`
					: options.agentCli,
			WORKSPACE_DIRS: workdir,
			TASK_TIMEOUT: String(options.taskTimeout || 30),
			ECHO_AGENT_OUT: echoOut,
		},
	});
	child.stdout.on("data", () => {});
	child.stderr.on("data", () => {});

	const ready = await waitFor(() => mock.callsFor("setMyCommands").length > 0, {
		timeoutMs: 15000,
	});
	assert.ok(ready, "daemon did not connect to the mock Bot API");
	mock.clearCalls();

	const instance = {
		chat,
		mock,
		child,
		home,
		workdir,
		echoOut,
		async stop() {
			child.kill("SIGTERM");
			await mock.stop();
		},
		async waitForMessage(predicate, chatId = chat, timeoutMs = 8000) {
			const hit = await waitFor(
				() => {
					const sent = mock
						.callsFor("sendMessage")
						.filter((c) => String(c.payload.chat_id) === String(chatId));
					return (
						sent.find((c) => predicate(String(c.payload.text || ""))) || null
					);
				},
				{ timeoutMs },
			);
			return hit ? String(hit.payload.text) : null;
		},
		async sendText(text, chatId = chat) {
			mock.clearCalls();
			mock.pushMessage(text, chatId);
			return this.waitForMessage(() => true, chatId);
		},
	};

	return instance;
}

test("/help answers with the command guide", async () => {
	const app = await startDaemon();
	try {
		const reply = await app.sendText("/help");
		assert.ok(reply, "no reply to /help");
		assert.match(reply, /Welcome to Telegram Interactive Agent Bridge/);
	} finally {
		await app.stop();
	}
});

test("/status reports an idle daemon", async () => {
	const app = await startDaemon();
	try {
		const reply = await app.sendText("/status");
		assert.match(reply, /System Status/);
		assert.match(reply, /Idle \/ Ready/);
	} finally {
		await app.stop();
	}
});

test("/stop with nothing running says so", async () => {
	const app = await startDaemon();
	try {
		const reply = await app.sendText("/stop");
		assert.match(reply, /No task is currently running/);
	} finally {
		await app.stop();
	}
});

test("an unknown command is not forwarded to the agent", async () => {
	const app = await startDaemon();
	try {
		const reply = await app.sendText("/definitelynotacommand");
		assert.match(reply, /Unknown command/);
		assert.ok(
			!fs.existsSync(app.echoOut),
			"agent should not have been spawned",
		);
	} finally {
		await app.stop();
	}
});

test("a plain message runs the agent and reports its output", async () => {
	const app = await startDaemon();
	try {
		app.mock.clearCalls();
		app.mock.pushMessage("fix the failing test", app.chat);

		const output = await app.waitForMessage((t) => t.includes("ARGS"));
		assert.ok(output, "no agent output in the reply");
		assert.match(output, /Task Finished/);
		assert.match(output, /fix the failing test/);

		const args = JSON.parse(fs.readFileSync(app.echoOut, "utf8"));
		// node <echo-agent.js> "<prompt>"
		assert.deepStrictEqual(args, ["fix the failing test"]);
	} finally {
		await app.stop();
	}
});

test("shell metacharacters in a prompt are passed as text, not executed", async () => {
	const app = await startDaemon();
	const marker = path.join(app.home, "pwned-marker");
	const prompt = `say $(touch ${marker}) and \`touch ${marker}.bt\` please`;
	try {
		app.mock.clearCalls();
		app.mock.pushMessage(prompt, app.chat);

		const output = await app.waitForMessage((t) => t.includes("ARGS"));
		assert.ok(output, "agent did not run");
		await new Promise((r) => setTimeout(r, 200));

		assert.ok(!fs.existsSync(marker), "$(...) was executed by a shell");
		assert.ok(
			!fs.existsSync(`${marker}.bt`),
			"backticks were executed by a shell",
		);

		const args = JSON.parse(fs.readFileSync(app.echoOut, "utf8"));
		assert.deepStrictEqual(args, [prompt]);
	} finally {
		await app.stop();
	}
});

test("messages from an unauthorized chat are refused", async () => {
	const app = await startDaemon();
	try {
		const reply = await app.sendText("hello", 999);
		assert.match(reply, /Unauthorized/);
		assert.ok(!fs.existsSync(app.echoOut), "agent must not run for a stranger");
	} finally {
		await app.stop();
	}
});

test("/stop terminates a running task", async () => {
	const app = await startDaemon({
		agentCli: `${process.execPath} ${SLOW}`,
		taskTimeout: 60,
	});
	try {
		app.mock.clearCalls();
		app.mock.pushMessage("long job", app.chat);
		const started = await app.waitForMessage((t) =>
			t.includes("Starting Task"),
		);
		assert.ok(started, "task did not start");

		const reply = await app.sendText("/stop");
		assert.match(reply, /Stopping running task/);

		const finished = await app.waitForMessage((t) =>
			/Task (Failed|Finished)/.test(t),
		);
		assert.ok(finished, "no result message after stopping");
	} finally {
		await app.stop();
	}
});

test("a task that overruns TASK_TIMEOUT is killed and reported", async () => {
	const app = await startDaemon({
		agentCli: `${process.execPath} ${SLOW}`,
		taskTimeout: 1,
	});
	try {
		app.mock.clearCalls();
		app.mock.pushMessage("hang forever", app.chat);
		const finished = await app.waitForMessage(
			(t) => /Task (Failed|Finished)/.test(t),
			app.chat,
			15000,
		);
		assert.ok(finished, "timeout was not reported");
		assert.match(finished, /Task Failed/);
	} finally {
		await app.stop();
	}
});

test("switching language changes the confirmation copy", async () => {
	const app = await startDaemon();
	try {
		app.mock.clearCalls();
		app.mock.pushCallback("lang:ar", app.chat);
		const switched = await app.waitForMessage((t) => /تم تغيير اللغة/.test(t));
		assert.ok(switched, "no arabic confirmation");
		assert.ok(app.mock.callsFor("answerCallbackQuery").length > 0);

		app.mock.clearCalls();
		app.mock.pushCallback("lang:en", app.chat);
		const back = await app.waitForMessage((t) => /Language switched/.test(t));
		assert.ok(back, "language did not switch back");
	} finally {
		await app.stop();
	}
});

test("a missing agent binary is reported instead of crashing", async () => {
	const app = await startDaemon({
		agentCli: path.join(os.tmpdir(), "definitely-not-installed-agent"),
		taskTimeout: 5,
	});
	try {
		app.mock.clearCalls();
		app.mock.pushMessage("hello", app.chat);
		const failed = await app.waitForMessage(
			(t) => /Failed to spawn|command not found/.test(t),
			app.chat,
			10000,
		);
		assert.ok(failed, "no spawn failure reported");
		// The daemon keeps serving after the failure.
		const status = await app.sendText("/status");
		assert.match(status, /System Status/);
	} finally {
		await app.stop();
	}
});
