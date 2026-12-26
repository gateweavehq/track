import { RUN_STATES, WORK_RUN_EXECUTORS, type WorkRunExecutor } from "@gateweave/track-protocol";
import { githubRepository } from "@gateweave/track-protocol/valibot";
import * as v from "valibot";

/** An assignment's approval for a runner: where its work goes and how its last attempt ended. */
export const approvalSchema = v.object({
	requestId: v.string(),
	repository: v.string(),
	executor: v.picklist(WORK_RUN_EXECUTORS),
	sourceId: v.string(),
	activeAttemptId: v.nullable(v.string()),
	lastAttemptId: v.nullable(v.string()),
	lastAttemptState: v.nullable(v.picklist(RUN_STATES)),
});
export type WorkRunApproval = v.InferOutput<typeof approvalSchema>;

export const WORK_RUN_EXECUTOR_LABELS: Record<WorkRunExecutor, string> = {
	"local-runner": "Local runner",
	cloud: "Cloud",
};

export type ApprovalAnswer =
	| { ok: true; approval: WorkRunApproval | null }
	| { ok: false; message: string };

const FAILED = "Track could not answer. Try again.";

/** Posts from this page, so the gateway sees Track's own origin and the session. */
async function post(action: "approval" | "register", body: object): Promise<Response> {
	return fetch(`/api/work-runs/${action}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function refusal(response: Response): Promise<string> {
	const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
	return typeof body?.error === "string" ? body.error : FAILED;
}

/** The issue's current approval, or null when its assignment has none. */
export async function readApproval(workspace: string, issue: string): Promise<ApprovalAnswer> {
	try {
		const response = await post("approval", { workspace, issue });
		if (response.status === 404) return { ok: true, approval: null };
		if (!response.ok) return { ok: false, message: await refusal(response) };
		const parsed = v.safeParse(approvalSchema, await response.json());
		return parsed.success ? { ok: true, approval: parsed.output } : { ok: false, message: FAILED };
	} catch {
		return { ok: false, message: FAILED };
	}
}

export interface ApprovalForm {
	repository: string;
	sourceId: string;
	executor: WorkRunExecutor;
}

/**
 * Approves the issue's current assignment for a runner. The same approval again answers with the
 * one already made; a different one is refused with the server's reason.
 */
export async function approveWorkRun(
	workspace: string,
	issue: string,
	form: ApprovalForm,
): Promise<ApprovalAnswer> {
	try {
		const response = await post("register", { workspace, issue, ...form });
		if (!response.ok) return { ok: false, message: await refusal(response) };
		const parsed = v.safeParse(v.omit(approvalSchema, ["sourceId"]), await response.json());
		return parsed.success
			? { ok: true, approval: { ...parsed.output, sourceId: form.sourceId } }
			: { ok: false, message: FAILED };
	} catch {
		return { ok: false, message: FAILED };
	}
}

/** The repository as the server keeps it, or null when it is not a GitHub `owner/repo`. */
export function normalizeRepository(value: string): string | null {
	const parsed = v.safeParse(githubRepository, value);
	return parsed.success ? parsed.output : null;
}
