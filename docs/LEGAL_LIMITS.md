# Legal and product limits

## ChatGPT is the model

The primary workflow uses an ordinary ChatGPT conversation and a custom MCP app. ChatGPT performs reasoning and tool selection; GPT-Agent executes the local MCP tools. No separate OpenAI model API is called by GPT-Agent.

The OpenAI Platform runtime key used by Secure MCP Tunnel authenticates the tunnel control plane. It is not a ChatGPT subscription token and is not used to pay for model inference.

## Plan and workspace access

- ChatGPT Business is the primary target for write-capable custom MCP apps.
- Custom app creation/publishing may require a Business workspace admin or owner.
- ChatGPT Pro custom MCP access is read/fetch-only in the supported configuration; GPT-Agent also removes write and command tools in its Pro profile.
- Custom MCP apps are used in ordinary ChatGPT conversations, not ChatGPT Agent Mode.
- Workspace policy, account eligibility and product availability can change; follow the current OpenAI Help Center and Platform docs.

## No subscription-token extraction

GPT-Agent does not use Sign in with ChatGPT (SIWC), scrape ChatGPT browser sessions, read cookies, extract internal tokens, or turn a ChatGPT subscription into a shared API.

The OpenAI [Sign in with ChatGPT DevKit](https://github.com/openai/sign-in-with-chatgpt-devkit) currently carries a Noncommercial License. It is not used in this business-oriented project. A separate written permission would be required before using OpenAI's DevKit code for a commercial/business purpose.

## API credits are optional and separate

OpenAI may offer API credits to eligible ChatGPT subscriptions/workspaces. Those credits are separate from ordinary ChatGPT messages and are not required for this MCP integration. If a future standalone Responses API mode is added, it must use the official API and the user's own authorized API organization/credits; it must not pretend that subscription messages are API balance.

See [OpenAI's ChatGPT API credits guide](https://developers.openai.com/api/docs/guides/chatgpt-api-credits).

## Third-party software

GPT-Agent-authored code is MIT. A small patch parser is adapted from ChatGPT Local Coder under its MIT license; see [Third-party notices](../THIRD_PARTY_NOTICES.md). OpenChatX, AgentPorter, Local Coding Agent and other research candidates are not vendored wholesale.

The official OpenAI tunnel-client is distributed separately by OpenAI under its own license. It is downloaded from the official release page, not copied into this repository.
