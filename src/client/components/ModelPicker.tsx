import { Check, ChevronDown, Cpu, RefreshCw } from "lucide-react";
import { useId } from "react";
import { createPortal } from "react-dom";
import { supportsImageInput } from "../../shared/modalities.ts";
import { useI18n } from "../i18n";
import type { LLMProvider, ModelInfo } from "../types";
import { buttonClass, iconButtonClass } from "./ui/styles";
import { MENU_PANEL_CLASS, menuItemClass, useMenuPopover } from "./ui/useMenuPopover";

export interface ModelPickerProps {
  providers: LLMProvider[];
  activeProvider: LLMProvider | null;
  selectedModel: string;
  availableModels: ModelInfo[];
  loadingModels: boolean;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (model: string) => void;
  onRefreshModels: () => void;
}

const SECTION_LABEL_CLASS =
  "px-2 pt-1.5 pb-1 text-[10px] font-semibold tracking-wide text-slate-400 dark:text-slate-500";

/**
 * One button for choosing the LLM. The button shows the selected model (below 640px only
 * an icon, like the other header buttons); its menu lists the providers, then the models
 * of the selected provider. Choosing a provider keeps the menu open so that one of its
 * models can be picked next.
 */
export function ModelPicker({
  providers,
  activeProvider,
  selectedModel,
  availableModels,
  loadingModels,
  onSelectProvider,
  onSelectModel,
  onRefreshModels,
}: ModelPickerProps) {
  const { messages } = useI18n();
  const h = messages.header;
  const providerLabelId = useId();
  const modelLabelId = useId();
  const {
    open,
    menuStyle,
    triggerRef,
    menuRef,
    closeMenu,
    toggleMenu,
    handleMenuKeyDown,
    handleTriggerKeyDown,
  } = useMenuPopover({ align: "end", maxMenuHeight: 360 });

  if (providers.length === 0 || !activeProvider) {
    return null;
  }

  const modelOptions = availableModels.some((m) => m.id === selectedModel)
    ? availableModels
    : selectedModel
      ? [{ id: selectedModel, name: selectedModel, owned_by: "" }, ...availableModels]
      : availableModels;
  const selectedModelInfo = modelOptions.find((m) => m.id === selectedModel);
  const selectedModelLabel = selectedModelInfo
    ? selectedModelInfo.name || selectedModelInfo.id
    : "";
  const triggerText =
    selectedModelLabel || (loadingModels ? h.loadingModels : h.selectModelPlaceholder);
  const selectedSupportsVision = selectedModelInfo ? supportsImageInput(selectedModelInfo) : false;
  const summary = selectedModelLabel
    ? `${activeProvider.name} / ${selectedModelLabel}${selectedSupportsVision ? ` (${h.visionBadge})` : ""}`
    : activeProvider.name;

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={h.selectModelAria}
            onKeyDown={handleMenuKeyDown}
            style={menuStyle}
            className={MENU_PANEL_CLASS}
          >
            {providers.length > 1 && (
              <fieldset
                aria-labelledby={providerLabelId}
                className="min-w-0 border-b border-slate-100 pb-0.5 dark:border-slate-800"
              >
                <p id={providerLabelId} className={SECTION_LABEL_CLASS}>
                  {h.providerSectionLabel}
                </p>
                {providers.map((provider) => {
                  const selected = provider.id === activeProvider.id;
                  return (
                    <button
                      key={provider.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      title={provider.description || provider.name}
                      onClick={() => {
                        if (!selected) onSelectProvider(provider.id);
                      }}
                      className={menuItemClass(selected)}
                    >
                      <span className="min-w-0 flex-1 truncate">{provider.name}</span>
                      <Check
                        className={`h-3.5 w-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </fieldset>
            )}

            {/* fieldset has the implicit "group" role; min-w-0 lets long labels truncate */}
            <fieldset aria-labelledby={modelLabelId} className="min-w-0">
              <div className="flex items-center justify-between gap-2 pr-1">
                <p id={modelLabelId} className={SECTION_LABEL_CLASS}>
                  {h.modelSectionLabel}
                </p>
                {activeProvider.discover_models && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={onRefreshModels}
                    disabled={loadingModels}
                    aria-label={h.refreshModelsTitle}
                    title={h.refreshModelsTitle}
                    className={iconButtonClass("ghost", "xs")}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loadingModels ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                )}
              </div>
              {modelOptions.length > 0 ? (
                modelOptions.map((model) => {
                  const selected = model.id === selectedModel;
                  const label = model.name || model.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      data-autofocus={selected ? "true" : undefined}
                      title={label}
                      onClick={(event) => {
                        onSelectModel(model.id);
                        closeMenu(event.detail === 0);
                      }}
                      className={menuItemClass(selected)}
                    >
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      {supportsImageInput(model) && (
                        <span className="shrink-0 rounded-full bg-emerald-100/80 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          {h.visionBadge}
                        </span>
                      )}
                      <Check
                        className={`h-3.5 w-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })
              ) : (
                <p className="px-2 py-1.5 text-xs text-slate-400 dark:text-slate-500">
                  {loadingModels ? h.loadingModels : h.noModels}
                </p>
              )}
            </fieldset>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${h.selectModelAria}: ${summary}`}
        title={summary}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
        className={`${buttonClass("secondary", "md")} min-w-0 max-sm:px-2`}
      >
        <Cpu
          className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
          aria-hidden="true"
        />
        <span className="min-w-0 truncate max-sm:hidden sm:max-w-24 md:max-w-36 lg:max-w-52">
          {triggerText}
        </span>
        {selectedSupportsVision && (
          <span className="shrink-0 rounded-full bg-emerald-100/80 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 max-sm:hidden dark:bg-emerald-950/60 dark:text-emerald-300">
            {h.visionBadge}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform max-sm:hidden ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {menu}
    </>
  );
}
