/**
 * Shared types for Stage 9 (AI) - mirrors what
 * core/engine/methods/ai.py actually returns, field for field.
 */

export interface AIProvider {
  id: string;
  name: string;
  providerType: "openai_compatible" | "anthropic" | "google" | "ollama" | "lmstudio";
  apiBaseUrl: string;
  model: string;
  hasApiKey: boolean;
  temperature: number;
  maxTokens: number;
  timeoutSeconds: number;
  retryCount: number;
  organizationId: string | null;
  customHeaders: Record<string, string>;
  enabled: boolean;
  maxTokensPerRequest: number | null;
  maxRequestsPerHour: number | null;
  maxRequestsPerDay: number | null;
  dailySpendingLimitCents: number | null;
  monthlySpendingLimitCents: number | null;
  maxContextSize: number | null;
  maxAttachmentSizeBytes: number | null;
  inputCostPer1kCents: number | null;
  outputCostPer1kCents: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContextItemRef {
  type: "font" | "project" | "moodboard" | "brand_system" | "comparison" | "template" | "journal";
  id: string;
}

export interface AIMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  contextItems: ContextItemRef[];
  inputTokens: number | null;
  outputTokens: number | null;
  error: string | null;
  createdAt: string;
}

export interface ConversationLink {
  linkId: string;
  type: ContextItemRef["type"];
  id: string;
}

export interface AIConversation {
  id: string;
  title: string;
  favorite: boolean;
  pinned: boolean;
  providerId: string | null;
  tags: string[];
  links: ConversationLink[];
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  messages?: AIMessage[];
}

export interface AIPrompt {
  id: string;
  name: string;
  category: string | null;
  promptText: string;
  variables: string[];
  isBuiltin: boolean;
  createdAt: string;
}

export interface UsageSummary {
  requestsToday: number;
  inputTokensToday: number;
  outputTokensToday: number;
  estimatedCostCentsToday: number;
  dailyBudgetRemainingCents: number | null;
  byProvider: { providerId: string; providerName: string; model: string; requests: number; tokens: number; costCents: number }[];
}

export interface ContextSources {
  fonts: { id: string; label: string }[];
  projects: { id: string; label: string }[];
  moodboards: { id: string; label: string }[];
  brandSystems: { id: string; label: string }[];
  comparisons: { id: string; label: string }[];
  templates: { id: string; label: string }[];
  journal: { id: string; label: string }[];
}

export const PROVIDER_TYPE_LABELS: Record<string, string> = {
  openai_compatible: "OpenAI-compatible (OpenAI, DeepSeek, Grok, OpenRouter, custom)",
  anthropic: "Anthropic",
  ollama: "Ollama (local)",
  lmstudio: "LM Studio (local)",
  google: "Google (not yet supported)",
};

/**
 * One-click presets shown at the top of the provider form. `local`
 * presets make clear the API key is optional (the form says so), and
 * endpoint/model are pre-filled so a first-time Ollama or LM Studio
 * user has zero guesswork.
 */
export interface ProviderPreset {
  id: string;
  label: string;
  hint: string;
  providerType: AIProvider["providerType"];
  apiBaseUrl: string;
  model: string;
  local: boolean;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    hint: "gpt-4o family, hosted",
    providerType: "openai_compatible",
    apiBaseUrl: "https://api.openai.com/v1",
    model: "gpt-4o",
    local: false,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    hint: "deepseek-chat, hosted",
    providerType: "openai_compatible",
    apiBaseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    local: false,
  },
  {
    id: "grok",
    label: "Grok (xAI)",
    hint: "grok-2, hosted",
    providerType: "openai_compatible",
    apiBaseUrl: "https://api.x.ai/v1",
    model: "grok-2-latest",
    local: false,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    hint: "one key, many models",
    providerType: "openai_compatible",
    apiBaseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o",
    local: false,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    hint: "Claude, hosted",
    providerType: "anthropic",
    apiBaseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-6",
    local: false,
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    hint: "localhost - no API key needed",
    providerType: "ollama",
    apiBaseUrl: "http://localhost:11434/v1",
    model: "llama3",
    local: true,
  },
  {
    id: "lmstudio",
    label: "LM Studio (local)",
    hint: "localhost - no API key needed",
    providerType: "lmstudio",
    apiBaseUrl: "http://localhost:1234/v1",
    model: "local-model",
    local: true,
  },
];

export function isLocalProviderType(providerType: string): boolean {
  return providerType === "ollama" || providerType === "lmstudio";
}

export const CONTEXT_TYPE_LABELS: Record<ContextItemRef["type"], string> = {
  font: "Fonts",
  project: "Projects",
  moodboard: "Moodboards",
  brand_system: "Brand Systems",
  comparison: "Comparisons",
  template: "Templates",
  journal: "Journal Entries",
};
