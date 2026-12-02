import { useTranslation } from "react-i18next";

import {
  CHATGPT_SUBSCRIPTION_CONTEXT_WINDOW,
  isGptModelId,
  positiveInteger,
} from "@/lib/modelMetadata";
import { cn } from "@/lib/utils";

/**
 * GPT 模型的窗口填得比订阅窗口大时，在输入框下提醒一句。手填的值照用不拦，
 * 只是中转站的 GPT 多半来自订阅，写大了要等上游拒收才失败。
 */
export function GptContextWindowHint({
  modelId,
  contextWindow,
  className,
}: {
  modelId: string | undefined;
  contextWindow: unknown;
  className?: string;
}) {
  const { t } = useTranslation();
  const window = positiveInteger(contextWindow);
  if (
    !modelId ||
    !isGptModelId(modelId) ||
    window === undefined ||
    window <= CHATGPT_SUBSCRIPTION_CONTEXT_WINDOW
  ) {
    return null;
  }
  return (
    <p className={cn("text-xs leading-relaxed text-warning-text", className)}>
      {t("providerForm.gptContextWindowHint", {
        defaultValue:
          "有些 ChatGPT 订阅中转的窗口或压缩阈值是 272K。真实窗口更大的 API 中转可以照实填写；若上游实际只给 272K，写大会等上游拒收时这一轮失败。",
      })}
    </p>
  );
}
