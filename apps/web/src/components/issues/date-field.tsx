import { calendarDate } from "@gateweave/track-protocol/valibot";
import { useHydrated } from "@tanstack/react-router";
import { X } from "lucide-react";
import { type Ref, useId } from "react";
import * as v from "valibot";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { localZone } from "#/lib/cycles";
import { cn } from "#/lib/utils";

/**
 * A calendar day picked with the browser's own date input, and a button that clears it. `min` and
 * `max` keep a start date before its due date in the picker, though neither is enforced.
 */
export function DateField({
	label,
	value,
	onChange,
	min,
	max,
	overdue = false,
	timeZone,
	compact = false,
	inputRef,
}: {
	label: string;
	value: string | null;
	onChange: (value: string | null) => void;
	min?: string | null;
	max?: string | null;
	overdue?: boolean;
	/** The zone the day is counted in, named where it differs from the reader's. */
	timeZone?: string | null;
	/** One line whatever the zone, as table rows need: its name is a tooltip, not a line of text. */
	compact?: boolean;
	inputRef?: Ref<HTMLInputElement>;
}) {
	// The server does not know the reader's zone, so its first paint names none.
	const hydrated = useHydrated();
	const elsewhere = hydrated && timeZone && timeZone !== localZone() ? timeZone : null;
	const zoneId = useId();
	const zoneNote = elsewhere ? `${elsewhere.replaceAll("_", " ")} time` : undefined;
	return (
		<div
			title={compact ? zoneNote : undefined}
			className="relative flex flex-wrap items-center gap-x-1"
		>
			<Input
				ref={inputRef}
				type="date"
				value={value ?? ""}
				min={min ?? undefined}
				max={max ?? undefined}
				onChange={(event) => {
					const next = event.target.value;
					// While a year is being typed the input can hold one the protocol would refuse.
					if (next === "") onChange(null);
					else if (v.safeParse(calendarDate, next).success && next !== value) onChange(next);
				}}
				aria-label={label}
				aria-describedby={zoneNote && zoneId}
				className={cn(
					"h-8 min-w-0 flex-1 border-transparent px-2 shadow-none hover:bg-accent focus-visible:bg-transparent",
					!value && "text-muted-foreground",
					overdue && "text-destructive",
				)}
			/>
			{value && (
				<Button
					variant="ghost"
					size="icon"
					className="size-8 shrink-0"
					aria-label={`Clear the ${label.toLowerCase()}`}
					onClick={() => onChange(null)}
				>
					<X />
				</Button>
			)}
			{zoneNote && (
				<p
					id={zoneId}
					className={compact ? "sr-only" : "w-full px-2 text-xs text-muted-foreground"}
				>
					{zoneNote}
				</p>
			)}
		</div>
	);
}
