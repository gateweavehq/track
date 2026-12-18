import { useEffect, useState } from "react";
import { InvitationActions } from "#/components/invitation-page";
import { authClient } from "#/lib/auth-client";

type Invitation = NonNullable<
	Awaited<ReturnType<typeof authClient.organization.listUserInvitations>>["data"]
>[number];

export function PendingInvitations({ user }: { user: { email: string; emailVerified: boolean } }) {
	return user.emailVerified ? <InvitationList key={user.email} email={user.email} /> : null;
}

function InvitationList({ email }: { email: string }) {
	const [items, setItems] = useState<Invitation[]>([]);

	useEffect(() => {
		let active = true;
		async function load() {
			const { data } = await authClient.organization.listUserInvitations();
			if (!active || !data) return;
			setItems(
				data.filter(
					(item) =>
						item.email.toLowerCase() === email.toLowerCase() &&
						item.status === "pending" &&
						new Date(item.expiresAt).getTime() > Date.now(),
				),
			);
		}
		void load().catch(() => {
			// A failed request should leave the workspace picker usable.
		});
		return () => {
			active = false;
		};
	}, [email]);

	if (!items.length) return null;
	return (
		<section className="space-y-2">
			<h2 className="text-sm font-medium">Workspace invitations</h2>
			<ul className="divide-y rounded-lg border">
				{items.map((item) => (
					<li
						key={item.id}
						className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
					>
						<div>
							<p className="font-medium">{item.organizationName}</p>
							<p className="text-muted-foreground">Role: {item.role}</p>
						</div>
						<InvitationActions
							invitationId={item.id}
							workspace={{ id: item.organizationId }}
							onFinished={() => setItems((rows) => rows.filter((row) => row.id !== item.id))}
						/>
					</li>
				))}
			</ul>
		</section>
	);
}
