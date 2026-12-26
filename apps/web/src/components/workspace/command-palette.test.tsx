// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "./command-palette";

const createIssue = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useParams: () => ({}) }));
vi.mock("@gateweave/track-sync-client/react", () => ({
	shallowEqual: Object.is,
	useQuery: () => [],
}));
vi.mock("#/lib/queries", () => ({
	useProjectList: () => [],
	useTeams: () => [],
	useTeamsById: () => new Map(),
	useTemplates: () => [],
}));
vi.mock("#/lib/mutations", () => ({ useUpdateIssue: () => () => {} }));
vi.mock("#/lib/use-export", () => ({ useExportIssues: () => () => {} }));
vi.mock("./context", () => ({
	isAdmin: () => false,
	useMyRole: () => "member",
	useWorkspace: () => ({ slug: "ws" }),
	useWorkspaceActions: () => ({ createIssue }),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Element.prototype.scrollIntoView ??= () => {};

let open: () => void;
function Page() {
	const [shown, setShown] = useState(false);
	open = () => setShown(true);
	return (
		<main>
			<input id="own" />
			{shown && <CommandPalette onClose={() => setShown(false)} />}
		</main>
	);
}

it("gives the focus back when nothing is chosen, and leaves it alone otherwise", async () => {
	const root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => root.render(<Page />));
	const own = document.querySelector<HTMLInputElement>("#own");
	const press = async (key: string) => {
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
			);
		});
		// Radix moves the focus in a task of its own after the dialog is gone.
		await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
		expect(document.querySelector('[role="dialog"]')).toBeNull();
	};

	own?.focus();
	await act(async () => open());
	expect(document.activeElement).not.toBe(own);
	await press("Escape");
	expect(document.activeElement).toBe(own);

	await act(async () => open());
	await press("Enter");
	expect(createIssue).toHaveBeenCalledOnce();
	expect(document.activeElement).not.toBe(own);
	await act(async () => root.unmount());
});
