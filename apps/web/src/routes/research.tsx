import { EditorialChrome } from "@/components/editorial-chrome";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { CIRQUE_BENCHMARK_SUMMARY, CIRQUE_MODEL_DISPLAY_NAME } from "@cirque/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { BookOpen, ExternalLink, FileCode2, FileText } from "lucide-react";
import { useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import whitePaperMarkdown from "../../../../docs/research/cirque-mountain-snowfall-paper.md?raw";
import engineeringOverviewMarkdown from "../../../../docs/research/how-cirque-works.md?raw";

type ReadingTab = "paper" | "overview";

type HastNodeLike = {
  type?: string;
  tagName?: string;
  value?: string;
  children?: HastNodeLike[];
  position?: { start?: { line?: number } };
};

function containsImageElement(node: HastNodeLike | undefined): boolean {
  if (!node?.children) {
    return false;
  }
  return node.children.some(
    (child) =>
      (child.type === "element" && child.tagName === "img") || containsImageElement(child),
  );
}

function extractNodeText(node: HastNodeLike | undefined): string {
  if (!node) return "";
  if (node.type === "text" && typeof node.value === "string") {
    return node.value;
  }
  return (node.children ?? []).map(extractNodeText).join("");
}

function findFirstElementByTag(
  node: HastNodeLike | undefined,
  tagName: string,
): HastNodeLike | undefined {
  if (!node?.children) return undefined;
  for (const child of node.children) {
    if (child.type === "element" && child.tagName === tagName) {
      return child;
    }
    const nested = findFirstElementByTag(child, tagName);
    if (nested) return nested;
  }
  return undefined;
}

function getResearchTableLabel(node: HastNodeLike | undefined): string {
  const firstHeader = findFirstElementByTag(node, "th");
  const headerText = extractNodeText(firstHeader).replace(/\s+/g, " ").trim();
  const line = node?.position?.start?.line;
  if (headerText && line) {
    return `Research data table: ${headerText} (line ${line})`;
  }
  if (headerText) {
    return `Research data table: ${headerText}`;
  }
  return line ? `Research data table (line ${line})` : "Research data table";
}

const RESEARCH_MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h2 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{children}</h2>
  ),
  h2: ({ children }) => (
    <h3 className="mt-8 border-t border-border/60 pt-5 text-lg font-semibold tracking-tight text-ink">
      {children}
    </h3>
  ),
  h3: ({ children }) => <h4 className="mt-5 text-base font-semibold text-ink">{children}</h4>,
  p: ({ node, children }) => {
    const hastNode = node as HastNodeLike | undefined;
    const onlyImage =
      hastNode?.children?.length === 1 &&
      hastNode.children[0]?.type === "element" &&
      hastNode.children[0].tagName === "img";
    if (onlyImage) {
      return <>{children}</>;
    }
    if (containsImageElement(hastNode)) {
      return (
        <div className="text-sm leading-relaxed text-ink-secondary sm:text-[15px]">
          {children}
        </div>
      );
    }
    return (
      <p className="text-sm leading-relaxed text-ink-secondary sm:text-[15px]">{children}</p>
    );
  },
  ul: ({ children }) => (
    <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary sm:text-[15px]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-ink-secondary sm:text-[15px]">
      {children}
    </ol>
  ),
  table: ({ node, children }) => {
    const label = getResearchTableLabel(node as HastNodeLike | undefined);
    return (
      <div
        tabIndex={0}
        role="region"
        aria-label={label}
        className="my-4 overflow-x-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
      >
        <table className="w-full border-collapse text-left text-xs sm:text-sm">{children}</table>
      </div>
    );
  },
  thead: ({ children }) => (
    <thead className="border-b border-border bg-surface-subtle text-ink">{children}</thead>
  ),
  th: ({ children }) => <th className="px-3 py-2 font-semibold">{children}</th>,
  td: ({ children }) => (
    <td className="border-t border-border/60 px-3 py-2 text-ink-secondary tabular-nums">
      {children}
    </td>
  ),
  code: ({ children }) => (
    <code className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre
      tabIndex={0}
      className="my-4 overflow-x-auto rounded-xl border border-border bg-surface-subtle p-4 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
    >
      {children}
    </pre>
  ),
  img: ({ src, alt }) => {
    const resolvedSrc = src?.startsWith("figures/") ? `/research/${src}` : src;
    return (
      <figure className="my-6 overflow-hidden rounded-xl border border-border bg-white p-2">
        <img
          src={resolvedSrc}
          alt={alt ?? "Cirque research figure"}
          className="h-auto w-full rounded-lg"
          loading="lazy"
        />
        {alt && (
          <figcaption className="mt-2 px-2 pb-1 text-center text-xs text-slate-600">
            {alt}
          </figcaption>
        )}
      </figure>
    );
  },
};

export const Route = createFileRoute("/research")({
  head: () => ({
    meta: [
      { title: "Cirque Research — White Paper & Engineering Overview" },
      {
        name: "description",
        content: `${CIRQUE_MODEL_DISPLAY_NAME} research white paper, Diebold-Mariano statistical baselines, feature ablations, and mountain weather engineering architecture.`,
      },
      { property: "og:title", content: "Cirque Research — White Paper & Engineering Overview" },
      {
        property: "og:description",
        content: `Open-source mountain snowfall post-processing research: CirqueBench datasets (${CIRQUE_BENCHMARK_SUMMARY.totalStations} stations), ${CIRQUE_MODEL_DISPLAY_NAME} holdout evaluations, and statistical verification.`,
      },
    ],
    links: [
      { rel: "alternate", type: "text/markdown", href: "/research.md" },
      { rel: "alternate", type: "application/json", href: "/research.json" },
    ],
  }),
  component: ResearchPage,
});

function ResearchPage() {
  const [activeTab, setActiveTab] = useState<ReadingTab>("paper");
  const sourceMarkdown =
    activeTab === "paper" ? whitePaperMarkdown : engineeringOverviewMarkdown;

  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="mb-8 flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="alpine">{CIRQUE_MODEL_DISPLAY_NAME} · Research Holdout</Badge>
              <Badge variant="outline">
                CirqueBench · {CIRQUE_BENCHMARK_SUMMARY.totalStations} Stations
              </Badge>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              Research &amp; Engineering Readings
            </h1>
            <p className="max-w-2xl text-sm text-ink-secondary">
              Peer-review statistical verification, feature ablations, and how Cirque turns free
              numerical weather feeds into sub-200 KB mountain snowfall forecasts.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Research reading format"
            onKeyDown={(event) => {
              const tabs: Array<{ id: ReadingTab; domId: string }> = [
                { id: "paper", domId: "research-tab-paper" },
                { id: "overview", domId: "research-tab-overview" },
              ];
              const currentIdx = activeTab === "paper" ? 0 : 1;
              let nextIdx: number | null = null;
              if (event.key === "ArrowRight") nextIdx = (currentIdx + 1) % tabs.length;
              else if (event.key === "ArrowLeft") nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
              else if (event.key === "Home") nextIdx = 0;
              else if (event.key === "End") nextIdx = tabs.length - 1;
              if (nextIdx === null) return;
              event.preventDefault();
              const target = tabs[nextIdx]!;
              setActiveTab(target.id);
              document.getElementById(target.domId)?.focus();
            }}
            className="inline-flex shrink-0 rounded-xl border border-border bg-surface-subtle p-1"
          >
            <button
              id="research-tab-paper"
              type="button"
              role="tab"
              aria-selected={activeTab === "paper"}
              aria-controls="research-tabpanel"
              tabIndex={activeTab === "paper" ? 0 : -1}
              onClick={() => setActiveTab("paper")}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                activeTab === "paper"
                  ? "bg-surface text-ink shadow-2xs"
                  : "text-ink-secondary hover:text-ink",
              )}
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Technical Paper
            </button>
            <button
              id="research-tab-overview"
              type="button"
              role="tab"
              aria-selected={activeTab === "overview"}
              aria-controls="research-tabpanel"
              tabIndex={activeTab === "overview" ? 0 : -1}
              onClick={() => setActiveTab("overview")}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                activeTab === "overview"
                  ? "bg-surface text-ink shadow-2xs"
                  : "text-ink-secondary hover:text-ink",
              )}
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Engineering Overview
            </button>
          </div>
        </div>

        <div className="mb-8 flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
          <a
            href="https://huggingface.co/datasets/andrewbierman/cirque-snotel-hrrr-3km"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 transition-colors hover:border-glacier/50 hover:text-ink"
          >
            Hugging Face Datasets
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href="https://huggingface.co/andrewbierman/cirque-1-edge"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 transition-colors hover:border-glacier/50 hover:text-ink"
          >
            Hugging Face Weights
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href="/research.md"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono transition-colors hover:border-glacier/50 hover:text-ink"
          >
            <FileCode2 className="h-3 w-3" aria-hidden="true" />
            research.md
          </a>
          <a
            href="/research.json"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono transition-colors hover:border-glacier/50 hover:text-ink"
          >
            <FileCode2 className="h-3 w-3" aria-hidden="true" />
            research.json
          </a>
        </div>

        <div
          id="research-tabpanel"
          role="tabpanel"
          aria-labelledby={activeTab === "paper" ? "research-tab-paper" : "research-tab-overview"}
        >
          <article className="space-y-4 rounded-2xl border border-border bg-surface/80 p-5 shadow-xs sm:p-8">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={RESEARCH_MARKDOWN_COMPONENTS}
            >
              {sourceMarkdown}
            </Markdown>
          </article>
        </div>
      </main>
    </EditorialChrome>
  );
}
