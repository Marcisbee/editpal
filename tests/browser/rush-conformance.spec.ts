/// <reference lib="dom" />

import { expect, type Locator, test } from "@playwright/test";

type RecordedEvent = {
	defaultPrevented: boolean;
	inputType?: string;
	key?: string;
	trusted: boolean;
	type: string;
};

async function placeCaretAtTextEnd(editor: Locator, text: string) {
	await editor.evaluate((element, value) => {
		const document = element.ownerDocument;
		const walker = document.createTreeWalker(
			element,
			NodeFilter.SHOW_TEXT,
		);
		let node: Text | undefined;
		while (walker.nextNode()) {
			const candidate = walker.currentNode as Text;
			if (candidate.data.includes(value)) {
				node = candidate;
				break;
			}
		}
		if (!node) {
			throw new Error(`Could not find ${value}`);
		}

		(element as HTMLElement).focus();
		const range = document.createRange();
		range.setStart(node, node.data.length);
		range.collapse(true);
		const selection = document.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		document.dispatchEvent(new Event("selectionchange"));
	}, text);
}

async function startRecording(editor: Locator) {
	await editor.evaluate((element) => {
		const target = element as HTMLElement & {
			__rushConformanceEvents?: RecordedEvent[];
		};
		target.__rushConformanceEvents = [];
		for (const type of ["keydown", "beforeinput", "input"]) {
			element.addEventListener(type, (event) => {
				const input = event as InputEvent;
				const keyboard = event as KeyboardEvent;
				target.__rushConformanceEvents?.push({
					defaultPrevented: event.defaultPrevented,
					inputType: input.inputType || undefined,
					key: keyboard.key || undefined,
					trusted: event.isTrusted,
					type: event.type,
				});
			});
		}
	});
}

async function recordedEvents(editor: Locator): Promise<RecordedEvent[]> {
	return await editor.evaluate((element) =>
		(element as HTMLElement & {
			__rushConformanceEvents?: RecordedEvent[];
		}).__rushConformanceEvents ?? []
	);
}

test.beforeEach(async ({ page }) => {
	await page.goto("/", { waitUntil: "domcontentloaded" });
});

test.describe("Rush conformance: in-page interactions", () => {
	test("synthetic selection, keyboard, and beforeinput exercise editor policy", async ({ page }) => {
		await page.getByRole("button", { name: "Basic" }).click();
		const editor = page.getByRole("textbox", {
			name: "Demo Markdown document",
		});
		const source = page.locator("textarea[name='content']");
		await placeCaretAtTextEnd(editor, "Type @ to try");
		const initial = await source.inputValue();
		await startRecording(editor);

		const result = await editor.evaluate((element) => {
			const keydown = new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				key: "z",
			});
			element.dispatchEvent(keydown);
			const beforeinput = new InputEvent("beforeinput", {
				bubbles: true,
				cancelable: true,
				data: "z",
				inputType: "insertText",
			});
			element.dispatchEvent(beforeinput);
			return {
				beforeinputPrevented: beforeinput.defaultPrevented,
				keydownPrevented: keydown.defaultPrevented,
			};
		});

		expect(result).toEqual({
			beforeinputPrevented: true,
			keydownPrevented: false,
		});
		await expect.poll(async () => (await source.inputValue()).length).toBe(
			initial.length + 1,
		);
		await expect(source).toHaveValue(/Type @ to try[^\n]*file\.z/);
		expect(await recordedEvents(editor)).toEqual([
			expect.objectContaining({
				key: "z",
				trusted: false,
				type: "keydown",
			}),
			expect.objectContaining({
				inputType: "insertText",
				trusted: false,
				type: "beforeinput",
			}),
		]);
	});

	test("role locators and synthetic actions span documents and open shadow roots", async ({ page }) => {
		await page.goto("/root-fixture.html", { waitUntil: "domcontentloaded" });
		const frame = page.frameLocator("iframe");
		const roots: Array<{
			editor: Locator;
			label: string;
			select: Locator;
		}> = [
			{
				editor: page.getByRole("textbox", { name: "Second scoped editor" }),
				label: "Second editor",
				select: page.getByRole("button", {
					name: "Select Second scoped editor",
				}),
			},
			{
				editor: page.getByRole("textbox", { name: "Shadow scoped editor" }),
				label: "Shadow editor",
				select: page.getByRole("button", {
					name: "Select Shadow scoped editor",
				}),
			},
			{
				editor: frame.getByRole("textbox", { name: "Iframe scoped editor" }),
				label: "Iframe editor",
				select: frame.getByRole("button", {
					name: "Select Iframe scoped editor",
				}),
			},
		];

		for (const root of roots) {
			await expect(root.editor).toHaveAttribute("role", "textbox");
			await expect(root.editor).toHaveAttribute("aria-multiline", "true");
			const clickTrusted = await root.select.evaluate((element) => {
				let trusted: boolean | undefined;
				element.addEventListener("click", (event) => {
					trusted = event.isTrusted;
				}, { once: true });
				(element as HTMLElement).click();
				return trusted;
			});
			expect(clickTrusted).toBe(false);
			await expect.poll(() =>
				root.editor.evaluate((element) => {
					const selection = element.ownerDocument.getSelection();
					return Boolean(
						selection?.focusNode && element.contains(selection.focusNode),
					) || element.getRootNode() instanceof ShadowRoot &&
							(element.getRootNode() as ShadowRoot).activeElement === element;
				})
			).toBe(true);

			const beforeinput = await root.editor.evaluate((element) => {
				const event = new InputEvent("beforeinput", {
					bubbles: true,
					cancelable: true,
					data: "?",
					inputType: "insertText",
				});
				element.dispatchEvent(event);
				return {
					prevented: event.defaultPrevented,
					trusted: event.isTrusted,
				};
			});
			expect(beforeinput).toEqual({ prevented: true, trusted: false });
			await expect(root.editor).toContainText(`${root.label}?`);
		}
	});
});

test.describe("Rush conformance: trusted native automation", () => {
	test("native keyboard input produces trusted events and updates the model", async ({ page }) => {
		await page.getByRole("button", { name: "Basic" }).click();
		const editor = page.getByRole("textbox", {
			name: "Demo Markdown document",
		});
		const source = page.locator("textarea[name='content']");
		await placeCaretAtTextEnd(editor, "Type @ to try");
		const initial = await source.inputValue();
		await startRecording(editor);

		await page.keyboard.type("z");

		await expect.poll(async () => (await source.inputValue()).length).toBe(
			initial.length + 1,
		);
		await expect(source).toHaveValue(/Type @ to try[^\n]*file\.z/);
		const events = await recordedEvents(editor);
		expect(events).toContainEqual(expect.objectContaining({
			key: "z",
			trusted: true,
			type: "keydown",
		}));
		expect(events).toContainEqual(expect.objectContaining({
			inputType: "insertText",
			trusted: true,
			type: "beforeinput",
		}));
	});

	test("native focus and keyboard input cross iframe and shadow boundaries", async ({ page }) => {
		await page.goto("/root-fixture.html", { waitUntil: "domcontentloaded" });
		const frame = page.frameLocator("iframe");
		const roots: Array<{
			editor: Locator;
			label: string;
			select: Locator;
		}> = [
			{
				editor: page.getByRole("textbox", { name: "Shadow scoped editor" }),
				label: "Shadow editor",
				select: page.getByRole("button", {
					name: "Select Shadow scoped editor",
				}),
			},
			{
				editor: frame.getByRole("textbox", { name: "Iframe scoped editor" }),
				label: "Iframe editor",
				select: frame.getByRole("button", {
					name: "Select Iframe scoped editor",
				}),
			},
		];

		for (const root of roots) {
			await root.select.click();
			await startRecording(root.editor);
			await page.keyboard.type("!");
			await expect(root.editor).toContainText(`${root.label}!`);
			const events = await recordedEvents(root.editor);
			expect(events).toContainEqual(expect.objectContaining({
				trusted: true,
				type: "keydown",
			}));
			expect(events).toContainEqual(expect.objectContaining({
				inputType: "insertText",
				trusted: true,
				type: "beforeinput",
			}));
		}
	});
});
