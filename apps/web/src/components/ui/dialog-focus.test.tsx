// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";

afterEach(async () => {
	cleanup();
	// A closing dialog or menu hands the focus back a moment later, while the page still has to stand.
	await new Promise((resolve) => setTimeout(resolve));
});

/** A page whose dialog is opened by state, as every dialog here is; `remove` takes its button away. */
function Page({ remove = false, field = false }: { remove?: boolean; field?: boolean }) {
	const [open, setOpen] = useState(false);
	const [gone, setGone] = useState(false);
	return (
		<main>
			<h1>Issues</h1>
			{!gone && (
				<button type="button" onClick={() => setOpen(true)}>
					Delete ENG-12
				</button>
			)}
			{open && (
				<Dialog
					open
					onOpenChange={(next) => {
						if (!next) {
							if (remove) setGone(true);
							setOpen(false);
						}
					}}
				>
					<DialogContent>
						<DialogTitle>Delete ENG-12?</DialogTitle>
						<DialogDescription>It goes for good.</DialogDescription>
						{field && (
							// oxlint-disable-next-line jsx-a11y/no-autofocus -- what the dialogs here do is what is tested.
							<input aria-label="Reason" autoFocus />
						)}
					</DialogContent>
				</Dialog>
			)}
		</main>
	);
}

it("gives the focus back to what opened the dialog when it closes", async () => {
	const page = render(<Page />);
	const opener = page.getByRole("button", { name: "Delete ENG-12" });
	opener.focus();
	fireEvent.click(opener);
	await waitFor(() => expect(page.getByRole("dialog")).toBeTruthy());
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
	await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("gives it to the page's heading when what opened the dialog is gone", async () => {
	const page = render(<Page remove />);
	const opener = page.getByRole("button", { name: "Delete ENG-12" });
	opener.focus();
	fireEvent.click(opener);
	await waitFor(() => expect(page.getByRole("dialog")).toBeTruthy());
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
	await waitFor(() =>
		expect(document.activeElement).toBe(page.getByRole("heading", { name: "Issues" })),
	);
});

it("gives it back to the opener when a field took the focus as the dialog opened", async () => {
	const page = render(<Page field />);
	const opener = page.getByRole("button", { name: "Delete ENG-12" });
	opener.focus();
	fireEvent.click(opener);
	await waitFor(() => expect(document.activeElement).toBe(page.getByLabelText("Reason")));
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	await waitFor(() => expect(document.activeElement).toBe(opener));
});
