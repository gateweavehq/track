// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CommandPalette } from "./command-palette";

const createIssue = vi.hoisted(() => vi.fn());
const sync = vi.hoisted(() => ({ loaded: true }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useParams: () => ({}) }));
vi.mock("@gateweave/track-sync-client/react", () => ({
	shallowEqual: Object.is,
	useQuery: () => [],
	useSyncStatus: () => ({ loaded: sync.loaded }),
}));
vi.mock("#/lib/queries", () => ({
	useProjectList: () => [],
	useTeams: () => [],
	useTeamsById: () => new Map(),
	useTemplates: () => [],
}));
vi.mock("#/lib/search", async (original) => ({
	...(await original<typeof import("#/lib/search")>()),
	search: () => [],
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

it("says it is loading, and exports nothing, before the workspace is there", async () => {
	const words = async () => {
		const root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root.render(<Page />));
		await act(async () => open());
		const before = document.body.textContent ?? "";
		const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
		if (!input) throw new Error("The palette has no field");
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "zzz");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const typed = document.body.textContent ?? "";
		await act(async () => root.unmount());
		return { before, typed };
	};
	sync.loaded = false;
	const early = await words();
	sync.loaded = true;
	const late = await words();

	expect(early.before).not.toContain("Export issues");
	expect(early.typed).toContain("Loading…");
	expect(early.typed).not.toContain("Nothing matches");
	expect(late.before).toContain("Export issues");
	expect(late.typed).toContain("Nothing matches “zzz”.");
});
