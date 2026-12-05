// Ambient names the browser modules use. Type-checking only; nothing here is shipped.

// markdown.js also runs under Node in the verify scripts, where Buffer exists.
declare const Buffer: { from(input: string, encoding?: string): { toString(encoding?: string): string } } | undefined;

interface Window {
  HUB_APP?: any;
  HUB_PANELS?: any;
  HUB_INTERACTIVE?: any;
  HUB_MCP?: any;
  HUB_BOARD?: any;
}
