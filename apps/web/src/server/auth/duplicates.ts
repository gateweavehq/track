import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import type { Database } from "../db";
import { schema } from "../db";
import { DatabaseError } from "../db/query-failure";

// The library reads and then writes, so of two requests at once both find nothing. The unique
// indexes of migrations/0024_one_of_each.sql refuse the second write, and this says what that
// means to the person, in place of a fault of the server.

const REFUSED = [
	{
		model: "invitation",
		columns: "invitation.organization_id, invitation.email",
		code: "INVITATION_ALREADY_PENDING",
		message: "An invitation to this address was just made. It is on its way.",
	},
	{
		model: "member",
		columns: "member.organization_id, member.user_id",
		// The library's own, for the same thing found by its read.
		code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		message: "User is already a member of this organization",
	},
] as const;

/** What a refused write means to the person, or the error as it was. */
function answer(model: string, error: unknown): unknown {
	if (!(error instanceof DatabaseError)) return error;
	const refused = REFUSED.find(
		(each) =>
			each.model === model && error.kind.includes(`UNIQUE constraint failed: ${each.columns}`),
	);
	if (!refused) return error;
	const { code, message } = refused;
	return APIError.from("CONFLICT", { code, message });
}

type Adapter = ReturnType<ReturnType<typeof drizzleAdapter>>;

function answering<Made extends Pick<Adapter, "create">>(made: Made): Made {
	const create: Adapter["create"] = async (data) => {
		try {
			return await made.create(data);
		} catch (error) {
			throw answer(data.model, error);
		}
	};
	return { ...made, create };
}

/** Better Auth's Drizzle adapter, with a refused twin answered as a conflict. */
export function databaseAdapter(db: Database) {
	const adapter = drizzleAdapter(db, { provider: "sqlite", schema });
	return (...options: Parameters<typeof adapter>): Adapter => {
		const made = adapter(...options);
		// A transaction hands its work an adapter of its own, as accepting an invitation does.
		const transaction: Adapter["transaction"] = (work) =>
			made.transaction((inside) => work(answering(inside)));
		return { ...answering(made), transaction };
	};
}
