/// <reference types="bun" />
import { afterEach, expect, test } from "bun:test";
import { $createLinkNode, LinkNode } from "@lexical/link";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  CLICK_COMMAND,
  type LexicalEditor,
  type TextNode,
} from "lexical";
import { act } from "react";
import { installDom, render } from "~/test/dom";

installDom("https://app.test/documents/1");

const { default: FloatingLinkEditorPlugin } = await import("./index");

let editor: LexicalEditor | undefined;
function Capture() {
  [editor] = useLexicalComposerContext();
  return null;
}

let unmount: (() => Promise<void>) | undefined;
const realOpen = window.open;
afterEach(async () => {
  window.open = realOpen;
  await unmount?.();
  unmount = undefined;
});

/** Ctrl-clicks a link stored with `url`: the address it shows, and the one opened. */
async function openStoredLink(url: string) {
  const opened: unknown[] = [];
  window.open = (address) => {
    opened.push(address);
    return null;
  };
  ({ unmount } = await render(
    <LexicalComposer
      initialConfig={{
        namespace: "link-test",
        nodes: [LinkNode],
        onError: (error) => {
          throw error;
        },
      }}
    >
      <Capture />
      <RichTextPlugin
        contentEditable={<ContentEditable />}
        ErrorBoundary={LexicalErrorBoundary}
      />
      <FloatingLinkEditorPlugin
        anchorElem={document.body}
        isLinkEditMode={false}
        setIsLinkEditMode={() => {}}
      />
    </LexicalComposer>,
  ));
  await act(async () => {
    editor?.update(
      () => {
        $getRoot()
          .clear()
          .append(
            $createParagraphNode().append(
              $createLinkNode(url).append($createTextNode("a link")),
            ),
          );
      },
      { discrete: true },
    );
  });
  const shown = document.querySelector("[contenteditable] a");
  await act(async () => {
    editor?.update(() => {
      $getRoot().getFirstDescendant<TextNode>()?.select(2, 2);
      editor?.dispatchCommand(
        CLICK_COMMAND,
        new MouseEvent("click", { ctrlKey: true }),
      );
    });
  });
  return { shown: shown?.getAttribute("href"), opened };
}

test("Ctrl-click opens a link at the address the page shows for it", async () => {
  for (const [stored, address] of [
    ["https://example.com/a", "https://example.com/a"],
    ["example.com/a", "https://example.com/a"],
    ["/documents/2", "/documents/2"],
    ["ftp://example.com/a", "about:blank"],
  ] as const) {
    const { shown, opened } = await openStoredLink(stored);
    expect(shown).toBe(address);
    expect(opened).toEqual([address]);
    await unmount?.();
    unmount = undefined;
  }
});
