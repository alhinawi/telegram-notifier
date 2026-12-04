#!/usr/bin/env node
// Test fixture: stands in for a coding agent CLI.
// Writes the argv it received to ECHO_AGENT_OUT (when set) and prints it.
const fs = require("fs");

const args = process.argv.slice(2);
const out = process.env.ECHO_AGENT_OUT;
if (out) {
	fs.writeFileSync(out, JSON.stringify(args), "utf8");
}
console.log(`ARGS ${JSON.stringify(args)}`);
process.exit(0);
