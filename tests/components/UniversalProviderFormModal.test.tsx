import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UniversalProviderFormModal } from "@/components/universal/UniversalProviderFormModal";
import { buildUniversalProviderSeed } from "@/lib/universalProviderSeed";
import type { Provider, UniversalProvider } from "@/types";

vi.mock("@/hooks/useDarkMode", () => ({
  useDarkMode: () => false,
}));

vi.mock("@/components/JsonEditor", () => ({
  default: ({ value }: { value: string }) => (
    <pre data-testid="json-editor">{value}</pre>
  ),
}));

vi.mock("@/components/ProviderIcon", () => ({
  ProviderIcon: () => null,
}));

vi.mock("@/components/common/FullScreenPanel", () => ({
  FullScreenPanel: ({
    isOpen,
    children,
    footer,
  }: {
    isOpen: boolean;
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) =>
    isOpen ? (
      <div>
        {children}
        {footer}
      </div>
    ) : null,
}));

const makeProvider = (id: string, apiKey: string): UniversalProvider => ({
  id,
  name: `Provider ${id}`,
  providerType: "newapi",
  baseUrl: "https://api.example.com",
  apiKey,
  apps: {
    claude: true,
    codex: true,
    gemini: true,
    pi: false,
    opencode: false,
    hermes: false,
  },
  models: {},
});

describe("UniversalProviderFormModal state reset", () => {
  it("resets showApiKey to password mode when switching providers or reopening", () => {
    const first = makeProvider("p1", "sk-first");
    const second = makeProvider("p2", "sk-second");

    const { rerender } = render(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={first}
      />,
    );

    const apiKeyInput = () =>
      document.getElementById("apiKey") as HTMLInputElement;
    expect(apiKeyInput()).toHaveAttribute("type", "password");

    const toggleButton = apiKeyInput().parentElement?.querySelector("button");
    expect(toggleButton).not.toBeNull();
    fireEvent.click(toggleButton!);
    expect(apiKeyInput()).toHaveAttribute("type", "text");

    rerender(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={second}
      />,
    );
    expect(apiKeyInput()).toHaveAttribute("type", "password");
    expect(apiKeyInput()).toHaveValue("sk-second");

    fireEvent.click(apiKeyInput().parentElement!.querySelector("button")!);
    expect(apiKeyInput()).toHaveAttribute("type", "text");

    rerender(
      <UniversalProviderFormModal
        isOpen={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={second}
      />,
    );
    rerender(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={second}
      />,
    );
    expect(apiKeyInput()).toHaveAttribute("type", "password");
  });

  it("shows the OpenCode model field and preview when enabled", () => {
    const provider: UniversalProvider = {
      ...makeProvider("p-oc", "sk-oc"),
      apps: {
        claude: false,
        codex: false,
        gemini: false,
        pi: false,
        opencode: true,
        hermes: false,
      },
      models: {
        opencode: { model: "oc-model", api: "openai-completions" },
      },
    };
    const { container } = render(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={provider}
      />,
    );

    expect(container.querySelector('input[value="oc-model"]')).not.toBeNull();
    expect(container.textContent).toContain("@ai-sdk/openai-compatible");
  });
});

describe("UniversalProviderFormModal copy seed", () => {
  it("starts with no target app selected and submits copied name and icon", () => {
    const source: Provider = {
      id: "source-codex",
      name: "My Relay",
      settingsConfig: {
        auth: { OPENAI_API_KEY: "sk-shared" },
        config: `model = "gpt-6.2-sol"
model_reasoning_effort = "high"
model_provider = "custom"

[model_providers.custom]
base_url = "https://relay.example/v1"
wire_api = "responses"
`,
      },
      icon: "openai",
      iconColor: "#123456",
      createdAt: 1,
      inFailoverQueue: false,
    };
    const seed = buildUniversalProviderSeed("codex", source);
    expect(seed).not.toBeNull();
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <UniversalProviderFormModal
        isOpen
        initialProvider={seed}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    expect(document.getElementById("name")).toHaveValue("My Relay");
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(6);
    for (const sw of switches) {
      expect(sw).toHaveAttribute("data-state", "unchecked");
    }
    const submit = screen.getByRole("button", { name: "添加" });
    expect(submit).toBeDisabled();
    expect(screen.getByText("未启用任何应用")).toBeInTheDocument();

    fireEvent.click(switches[0]);
    expect(switches[0]).toHaveAttribute("data-state", "checked");
    expect(switches[1]).toHaveAttribute("data-state", "unchecked");
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      name: "My Relay",
      icon: "openai",
      iconColor: "#123456",
      apps: {
        claude: true,
        codex: false,
        gemini: false,
        pi: false,
        opencode: false,
        hermes: false,
      },
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("UniversalProviderFormModal blank models", () => {
  const claudeEnv = () =>
    JSON.parse(screen.getAllByTestId("json-editor")[0].textContent!).env;

  // 与后端 to_claude_provider 的回落顺序对应
  it("previews and hints the main model for blank tiers", () => {
    render(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={{
          ...makeProvider("p1", "sk-first"),
          models: { claude: { model: "relay-main", haikuModel: "" } },
        }}
      />,
    );

    expect(claudeEnv()).toMatchObject({
      ANTHROPIC_MODEL: "relay-main",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "relay-main",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "relay-main",
    });
    expect(screen.getAllByPlaceholderText("relay-main")).toHaveLength(3);

    fireEvent.change(screen.getByDisplayValue("relay-main"), {
      target: { value: "" },
    });
    expect(claudeEnv()).toMatchObject({
      ANTHROPIC_MODEL: "claude-sonnet-5-5",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
    });
    expect(screen.getByPlaceholderText("claude-opus-5-5")).toHaveValue("");
  });
});

describe("UniversalProviderFormModal Codex base URL preview", () => {
  // 与后端 to_codex_provider 的规则对应
  it.each([
    ["https://api.example.com", "https://api.example.com/v1"],
    ["https://api.example.com/", "https://api.example.com/v1"],
    ["https://api.example.com/v1", "https://api.example.com/v1"],
    ["https://api.example.com/v1/", "https://api.example.com/v1"],
    ["https://api.example.com/openai", "https://api.example.com/openai"],
    ["api.example.com", "api.example.com/v1"],
  ])("previews %s as %s", (baseUrl, expected) => {
    render(
      <UniversalProviderFormModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        editingProvider={{ ...makeProvider("p1", "sk-first"), baseUrl }}
      />,
    );

    const { config } = JSON.parse(
      screen.getAllByTestId("json-editor")[1].textContent!,
    );
    expect(config).toContain(`base_url = "${expected}"`);
  });
});
