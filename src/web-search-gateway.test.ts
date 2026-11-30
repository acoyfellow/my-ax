import assert from "node:assert/strict";
import test from "node:test";
import { parseAnthropicWebSearchResponse, searchFetchFor } from "./web-search";

test("falls back to Anthropic web_search_20250305 via configured LLM gateway when AI websearch lacks BYOK", async () => {
  const seenUrls: string[] = [];
  const fakeHttpFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    seenUrls.push(String(url));
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; tools?: Array<{ type?: string }> };
    assert.equal(body.model, "claude-haiku-4-5");
    assert.equal(body.tools?.[0]?.type, "web_search_20250305");
    return Response.json({
      content: [
        {
          type: "web_search_tool_result",
          content: [
            { type: "web_search_result", title: "Cloudflare Durable Objects", url: "https://developers.cloudflare.com/durable-objects/", page_age: "2 days ago" },
            { type: "web_search_result", title: "Pricing", url: "https://developers.cloudflare.com/durable-objects/platform/pricing/", page_age: "1 week ago" },
          ],
        },
        {
          type: "text",
          text: "Durable Objects cost $0.15 per million requests.",
          citations: [
            {
              type: "web_search_result_location",
              url: "https://developers.cloudflare.com/durable-objects/platform/pricing/",
              title: "Pricing",
              cited_text: "Durable Objects cost $0.15 per million requests after 1 million a month.",
            },
          ],
        },
      ],
    });
  }) as typeof fetch;

  const search = searchFetchFor(
    {
      AI: { websearch: async () => Response.json({ ok: false, error: { code: "web_search_byok_not_configured" } }, { status: 400 }) },
      LLM_GATEWAY_URL: "https://gateway.example.com/openai",
      LLM_GATEWAY_TOKEN: "tok-test",
      LLM_GATEWAY_AUTH_HEADER: "cf-access-token",
    },
    { httpFetch: fakeHttpFetch },
  );
  const result = await search!("Cloudflare Durable Objects pricing");
  assert.deepEqual(seenUrls, ["https://gateway.example.com/anthropic/v1/messages"]);
  assert.deepEqual(result, {
    items: [
      { title: "Cloudflare Durable Objects", url: "https://developers.cloudflare.com/durable-objects/", description: "Updated 2 days ago" },
      {
        title: "Pricing",
        url: "https://developers.cloudflare.com/durable-objects/platform/pricing/",
        description: "Durable Objects cost $0.15 per million requests after 1 million a month.",
      },
    ],
  });
});

test("parseAnthropicWebSearchResponse falls back to citations when tool result block is empty", () => {
  const parsed = parseAnthropicWebSearchResponse({
    content: [
      {
        type: "text",
        text: "Found a result.",
        citations: [{ type: "web_search_result_location", url: "https://example.org/news", title: "Example News", cited_text: "Fresh headline." }],
      },
    ],
  });
  assert.deepEqual(parsed.items, [{ title: "Example News", url: "https://example.org/news", description: "Fresh headline." }]);
});
