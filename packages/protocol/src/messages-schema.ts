import type * as v from "valibot";
import type {
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	helloMessage,
	issueDetailsRequest,
	rulePreviewRequest,
} from "./valibot/messages";

/**
 * What clients send: the socket's frames (`clientMessage`) and the reads over HTTP beside the
 * snapshot (see messages.ts), with what a client checks an archive page against. The schemas
 * are Valibot's, in `./valibot/messages`, where each one's contract is written.
 */
export {
	archivedIssuesPage,
	archivedIssuesPageRequest,
	archivedIssuesRequest,
	clientMessage,
	helloMessage,
	issueDetailsRequest,
	mutateEnvelope,
	rulePreviewRequest,
} from "./valibot/messages";

export type HelloMessage = v.InferOutput<typeof helloMessage>;
export type RulePreviewRequest = v.InferOutput<typeof rulePreviewRequest>;
export type IssueDetailsRequest = v.InferOutput<typeof issueDetailsRequest>;
export type ArchivedIssuesRequest = v.InferOutput<typeof archivedIssuesRequest>;
export type ArchivedIssuesPageRequest = v.InferInput<typeof archivedIssuesPageRequest>;
