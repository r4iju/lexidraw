"use client";
import { keepPreviousData } from "@tanstack/react-query";
import {
  HTMLBlockNode as HeadlessHTMLBlockNode,
  SavedHTMLBlockSchema,
  snapshotDocument,
  type HTMLBlockTheme,
  type SavedHTMLBlock,
} from "@packages/lexical-nodes";
import { useTheme } from "next-themes";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "~/trpc/react";
import { Button } from "~/components/ui/button";
import { useHTMLBlockPreviews } from "../HTMLBlockPreviews";
/** Content taller than this scrolls inside the block, so no block takes over the page. */
const TALLEST_FIT = 2000;
export class HTMLBlockNode extends HeadlessHTMLBlockNode {
  $config() {
    return this.config("html-block", { extends: HeadlessHTMLBlockNode });
  }
  decorate() {
    return (
      <HTMLBlockView key={JSON.stringify(this.__block)} stored={this.__block} />
    );
  }
}
export function HTMLBlockView({ stored }: { stored: unknown }) {
  const parsed = SavedHTMLBlockSchema.safeParse(stored);
  if (!parsed.success)
    return <p role="status">HTML block content is unavailable.</p>;
  return <SavedBlock block={parsed.data} />;
}
/** The document theme the reader sees, once the theme provider has resolved it. */
function useReaderTheme(): HTMLBlockTheme | undefined {
  const { resolvedTheme, forcedTheme } = useTheme();
  const theme = forcedTheme ?? resolvedTheme;
  return theme === "dark" || theme === "light" ? theme : undefined;
}
/**
 * The frame's width in layout pixels, within what the renderer captures. Later
 * changes settle before they are reported, so resizing a window asks for one
 * capture rather than one per frame.
 */
function useFrameWidth() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>();
  // The frame's size is an external value only a ResizeObserver reports.
  useEffect(() => {
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first = true;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = Math.min(
        1280,
        Math.max(240, Math.round(entry.contentRect.width)),
      );
      clearTimeout(timer);
      timer = setTimeout(() => setWidth(next), first ? 0 : 300);
      first = false;
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [element]);
  return [setElement, width] as const;
}
/**
 * Whether the block is on or close to the reader's screen. Without an observer
 * the block counts as near, so it still starts.
 */
function useNearScreen() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  // Scroll position is an external value only an IntersectionObserver reports.
  useEffect(() => {
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setNear(entry.isIntersecting);
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, near] as const;
}
function SavedBlock({ block }: { block: SavedHTMLBlock }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const params = useParams<{ documentId?: string; id?: string }>();
  const documentId = params.documentId ?? params.id ?? "";
  const supplied = useHTMLBlockPreviews();
  const theme = useReaderTheme();
  const [frame, width] = useFrameWidth();
  const [section, near] = useNearScreen();
  const preview = useQuery(
    trpc.htmlBlocks.preview.queryOptions(
      {
        id: documentId,
        blockId: block.id,
        revision: block.revision,
        width: width ?? 800,
        theme: theme ?? "light",
      },
      {
        enabled:
          supplied === null &&
          Boolean(documentId) &&
          width !== undefined &&
          theme !== undefined,
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: Infinity,
        placeholderData: keepPreviousData,
      },
    ),
  );
  const [run, setRun] = useState<
    | { phase: "preview" }
    | { phase: "starting"; attempt: number }
    | { phase: "running"; attempt: number }
    | { phase: "failed"; message: string }
  >({ phase: "preview" });
  const current = useQuery(
    trpc.htmlBlocks.get.queryOptions(
      { id: documentId, blockId: block.id },
      {
        enabled: run.phase === "running" && supplied === null && near,
        retry: false,
        refetchInterval: 5000,
        staleTime: 4000,
      },
    ),
  );
  const invalidated =
    run.phase === "running" &&
    (current.isError ||
      (current.data !== undefined &&
        current.data.block.revision !== block.revision));
  const latestAttempt = useRef(0);
  const [diverged, setDiverged] = useState(false);
  // Each running instance starts at the saved height and grows from there.
  const instance =
    run.phase === "running" && !invalidated && supplied === null
      ? `${run.attempt}:${theme}`
      : undefined;
  const [fitted, setFitted] = useState<{ instance: string; height: number }>();
  // A theme change remounts the running instance at its saved starting state.
  const [instanceTheme, setInstanceTheme] = useState(theme);
  if (theme !== instanceTheme) {
    setInstanceTheme(theme);
    setDiverged(false);
    setFitted(undefined);
  }
  const snapshot = supplied?.[block.id] ?? preview.data;
  const matching =
    !invalidated && snapshot?.revision === block.revision
      ? snapshot
      : undefined;
  async function start() {
    const attempt = ++latestAttempt.current;
    setRun({ phase: "starting", attempt });
    setDiverged(false);
    try {
      const saved = await queryClient.fetchQuery(
        trpc.htmlBlocks.get.queryOptions(
          { id: documentId, blockId: block.id },
          { staleTime: 0 },
        ),
      );
      if (attempt !== latestAttempt.current) return;
      if (saved.block.revision !== block.revision)
        throw new Error(
          "This block changed. Reload the document before running it.",
        );
      setRun({ phase: "running", attempt });
    } catch (error) {
      if (attempt === latestAttempt.current)
        setRun({
          phase: "failed",
          message: error instanceof Error ? error.message : "Block unavailable",
        });
    }
  }
  // A block starts the first time it comes near the screen and keeps running after.
  const startable =
    near && run.phase === "preview" && supplied === null && Boolean(documentId);
  const startNow = useEffectEvent(() => void start());
  useEffect(() => {
    if (startable) startNow();
  }, [startable]);
  const footer = invalidated
    ? { message: "This block changed or access ended. Reload the document." }
    : run.phase === "failed"
      ? { message: run.message, action: "Try again" }
      : run.phase === "running" && diverged
        ? { action: "Reset" }
        : null;
  const image =
    matching?.status === "ready" ? (
      <img
        src={`data:image/png;base64,${matching.data}`}
        alt={`${block.description}, saved starting state`}
        width={matching.width}
        height={matching.height}
        className="block h-auto w-full"
      />
    ) : null;
  return (
    <section
      ref={section}
      tabIndex={-1}
      id={`html-block-${block.id}`}
      aria-label={block.description}
      className="my-4 w-full overflow-hidden rounded-lg border border-border"
      contentEditable={false}
    >
      <div
        ref={frame}
        className="relative overflow-hidden"
        style={
          // An exported preview was captured at paper width, so it keeps that shape in any column.
          supplied !== null
            ? { aspectRatio: `${snapshot?.width ?? 800} / ${block.height}` }
            : {
                // At least the saved height, which the preview was captured at.
                height:
                  instance !== undefined && fitted?.instance === instance
                    ? Math.min(
                        TALLEST_FIT,
                        Math.max(block.height, fitted.height),
                      )
                    : block.height,
              }
        }
      >
        {instance !== undefined ? (
          <RunningBlock
            key={instance}
            block={block}
            theme={theme ?? "light"}
            backdrop={image}
            onDiverge={() => setDiverged(true)}
            onFit={(height) => setFitted({ instance, height })}
          />
        ) : image ? (
          image
        ) : matching?.status === "failed" && matching.reason === "script" ? (
          <ScriptError message={matching.message} />
        ) : (
          <p
            role="status"
            className="flex h-full items-center justify-center p-4 text-center text-sm text-muted-foreground"
          >
            {matching?.status === "failed" || preview.isError
              ? "Saved-state preview unavailable."
              : "Preparing saved-state preview…"}
          </p>
        )}
      </div>
      {supplied === null && footer && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border p-3 print:hidden">
          {footer.action && (
            <Button
              type="button"
              variant="outline"
              onClick={(event) => {
                event.currentTarget
                  .closest("section")
                  ?.focus({ preventScroll: true });
                void start();
              }}
              aria-label={`${footer.action}: ${block.description}`}
            >
              {footer.action}
            </Button>
          )}
          {footer.message && (
            <span className="text-sm text-muted-foreground" role="status">
              {footer.message}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
/** The block's own script failed: the author can act on its message, so it is shown in full. */
function ScriptError({ message }: { message: string }) {
  return (
    <div role="status" className="flex h-full items-center justify-center p-4">
      <div className="max-h-full max-w-full overflow-auto rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
        <p className="font-medium text-destructive">Script error</p>
        <p className="mt-1 whitespace-pre-wrap break-words font-mono text-foreground">
          {message}
        </p>
      </div>
    </div>
  );
}
function RunningBlock({
  block,
  theme,
  backdrop,
  onDiverge,
  onFit,
}: {
  block: SavedHTMLBlock;
  theme: HTMLBlockTheme;
  /** Shown until the block has started, so starting does not flash an empty frame. */
  backdrop: ReactNode;
  /** The reader changed the block, or it failed: either way it left its saved starting state. */
  onDiverge: () => void;
  /** The tallest scrollable height this instance's page has had, in layout pixels. */
  onFit: (height: number) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready" }
    | { status: "failed"; message: string }
  >({ status: "loading" });
  const reportDiverged = useEffectEvent(() => onDiverge());
  const reportFit = useEffectEvent((height: number) => onFit(height));
  // The iframe DOM and interpreter are external resources disposed on restart or source change.
  useEffect(() => {
    let cancelled = false;
    let begun = false;
    let fitting = true;
    let running: { dispose(): void } | undefined;
    let tallest = 0;
    let width = 0;
    let measuring = 0;
    const element = frame.current;
    const page = element?.contentWindow;
    const fail = (message: string) => {
      fitting = false;
      cancelAnimationFrame(measuring);
      setState({ status: "failed", message });
      diverge();
    };
    const diverge = (event?: Event) => {
      // Moving focus through the block with Tab changes nothing in it.
      if (event?.type === "keydown" && (event as KeyboardEvent).key === "Tab")
        return;
      if (!cancelled) reportDiverged();
    };
    // Measured only once started, and after what can change the content: the
    // reader's input, pointer or focus, an image decoding, a new width. Never
    // in response to the frame's own resize, and never shrinking, so CSS that
    // depends on the frame's height cannot make it bounce.
    const fit = () => {
      measuring = 0;
      if (cancelled || !fitting) return;
      const height = element?.contentDocument?.documentElement.scrollHeight;
      if (!height || height <= tallest) return;
      tallest = height;
      reportFit(height);
    };
    const refit = () => {
      if (fitting) measuring ||= requestAnimationFrame(fit);
    };
    const resized = () => {
      const root = element?.contentDocument?.documentElement;
      if (cancelled || !fitting || !page || !root) return;
      if (page.innerWidth !== width) {
        width = page.innerWidth;
        refit();
        return;
      }
      // The frame took the height it asked for and the content still overflows
      // it, so the content follows the frame's height (`100vh`) and growing
      // again would only chase it.
      if (page.innerHeight === tallest && root.scrollHeight > tallest)
        fitting = false;
    };
    const start = async () => {
      const body = element?.contentDocument?.body;
      if (!body || begun) return;
      begun = true;
      try {
        const { prepareHTML, startHTMLBlock } = await import(
          "@packages/lexical-nodes/html-block/runtime"
        );
        if (cancelled) return;
        prepareHTML(body, block.html);
        for (const type of ["input", "change", "click", "keydown"])
          body.addEventListener(type, diverge, { capture: true });
        const interpreter = await startHTMLBlock(body, block, fail);
        if (cancelled) {
          interpreter.dispose();
          return;
        }
        running = interpreter;
        setState({ status: "ready" });
        width = page?.innerWidth ?? 0;
        fit();
        for (const type of [
          "input",
          "change",
          "click",
          "keydown",
          "keyup",
          "pointerover",
          "focusin",
          "toggle",
          "load",
        ])
          body.addEventListener(type, refit, { capture: true });
        page?.addEventListener("resize", resized);
      } catch (error) {
        if (cancelled) return;
        fail(error instanceof Error ? error.message : "Block could not start");
      }
    };
    const loaded = () => void start();
    element?.addEventListener("load", loaded);
    if (
      element?.contentDocument?.URL === "about:srcdoc" &&
      element.contentDocument.readyState === "complete"
    )
      void start();
    return () => {
      cancelled = true;
      element?.removeEventListener("load", loaded);
      page?.removeEventListener("resize", resized);
      cancelAnimationFrame(measuring);
      running?.dispose();
    };
  }, [block]);
  return (
    <>
      {state.status === "failed" ? (
        <ScriptError message={state.message} />
      ) : (
        state.status === "loading" && (
          <div className="absolute inset-0">
            {backdrop}
            <span role="status" className="sr-only">
              Loading interactive block…
            </span>
          </div>
        )
      )}
      <iframe
        ref={frame}
        title={block.description}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={snapshotDocument("", block.css, theme)}
        className="block h-full w-full border-0"
        style={{
          colorScheme: theme,
          visibility: state.status === "ready" ? undefined : "hidden",
        }}
      />
    </>
  );
}
