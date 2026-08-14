import { afterEach, describe, expect, it, vi } from "vitest";
import { isSafeCommand, isSubagentProcess } from "../src/core/tools/planner-safety.ts";

describe("isSafeCommand", () => {
	describe("safe commands", () => {
		it("allows basic read commands", () => {
			expect(isSafeCommand("ls -la")).toBe(true);
			expect(isSafeCommand("cat file.txt")).toBe(true);
			expect(isSafeCommand("head -n 10 file.txt")).toBe(true);
			expect(isSafeCommand("tail -f log.txt")).toBe(true);
			expect(isSafeCommand("grep pattern file")).toBe(true);
			expect(isSafeCommand("find . -name '*.ts'")).toBe(true);
		});

		it("allows git read commands", () => {
			expect(isSafeCommand("git status")).toBe(true);
			expect(isSafeCommand("git log --oneline")).toBe(true);
			expect(isSafeCommand("git diff")).toBe(true);
			expect(isSafeCommand("git branch")).toBe(true);
		});

		it("allows npm/yarn read commands", () => {
			expect(isSafeCommand("npm list")).toBe(true);
			expect(isSafeCommand("npm outdated")).toBe(true);
			expect(isSafeCommand("yarn info react")).toBe(true);
		});

		it("allows other safe commands", () => {
			expect(isSafeCommand("pwd")).toBe(true);
			expect(isSafeCommand("echo hello")).toBe(true);
			expect(isSafeCommand("wc -l file.txt")).toBe(true);
			expect(isSafeCommand("du -sh .")).toBe(true);
			expect(isSafeCommand("df -h")).toBe(true);
		});
	});

	describe("destructive commands", () => {
		it("blocks file modification commands", () => {
			expect(isSafeCommand("rm file.txt")).toBe(false);
			expect(isSafeCommand("rm -rf dir")).toBe(false);
			expect(isSafeCommand("mv old new")).toBe(false);
			expect(isSafeCommand("cp src dst")).toBe(false);
			expect(isSafeCommand("mkdir newdir")).toBe(false);
			expect(isSafeCommand("touch newfile")).toBe(false);
		});

		it("blocks git write commands", () => {
			expect(isSafeCommand("git add .")).toBe(false);
			expect(isSafeCommand("git commit -m 'msg'")).toBe(false);
			expect(isSafeCommand("git push")).toBe(false);
			expect(isSafeCommand("git checkout main")).toBe(false);
			expect(isSafeCommand("git reset --hard")).toBe(false);
		});

		it("blocks npm/yarn write commands", () => {
			expect(isSafeCommand("npm install")).toBe(false);
			expect(isSafeCommand("npm run build")).toBe(false);
			expect(isSafeCommand("yarn add react")).toBe(false);
		});

		it("blocks output redirection and editors", () => {
			expect(isSafeCommand("echo hello > file.txt")).toBe(false);
			expect(isSafeCommand("cat a.txt >> b.txt")).toBe(false);
			expect(isSafeCommand("vim file.txt")).toBe(false);
			expect(isSafeCommand("code .")).toBe(false);
		});

		it("blocks system commands", () => {
			expect(isSafeCommand("sudo apt install x")).toBe(false);
			expect(isSafeCommand("kill 1234")).toBe(false);
			expect(isSafeCommand("systemctl restart nginx")).toBe(false);
		});
	});
});

describe("isSubagentProcess", () => {
	const originalDepth = process.env.PI_SUBAGENT_DEPTH;

	afterEach(() => {
		if (originalDepth === undefined) {
			delete process.env.PI_SUBAGENT_DEPTH;
		} else {
			process.env.PI_SUBAGENT_DEPTH = originalDepth;
		}
		vi.restoreAllMocks();
	});

	it("returns false when PI_SUBAGENT_DEPTH is unset", () => {
		delete process.env.PI_SUBAGENT_DEPTH;
		expect(isSubagentProcess()).toBe(false);
	});

	it("returns false when PI_SUBAGENT_DEPTH is 0", () => {
		process.env.PI_SUBAGENT_DEPTH = "0";
		expect(isSubagentProcess()).toBe(false);
	});

	it("returns true when PI_SUBAGENT_DEPTH is set to a positive depth", () => {
		process.env.PI_SUBAGENT_DEPTH = "1";
		expect(isSubagentProcess()).toBe(true);
		process.env.PI_SUBAGENT_DEPTH = "3";
		expect(isSubagentProcess()).toBe(true);
	});
});
