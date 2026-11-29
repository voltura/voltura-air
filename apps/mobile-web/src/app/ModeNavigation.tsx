import { Fragment, useEffect, useRef, type Ref, type RefObject } from "react";
import { remoteModeIds, type RemoteModeId } from "../foundation/settings/remoteSettings";
import { ChevronDown } from "lucide-react";
import type { AppTab, MainAppTab, ModeDefinition } from "./appModeTabs";

interface ModeNavigationProps {
  className: string;
  modeTabs: ModeDefinition[];
  tab: AppTab;
  onSelect: (tab: MainAppTab) => void;
}

export function ModeNavigation({ className, modeTabs, onSelect, tab }: ModeNavigationProps) {
  return (
    <nav data-introduction-target="navigation" className={className} aria-label="Mode">
      {modeTabs.map(({ id, label, ariaLabel, Icon }) => (
        <button
          key={id}
          type="button"
          aria-label={ariaLabel}
          aria-current={tab === id ? "page" : undefined}
          className={tab === id ? "active" : ""}
          onClick={() => {
            onSelect(id);
          }}
        >
          <Icon aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

interface ModeSelectorProps {
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  modeTabs: ModeDefinition[];
  remoteMode: RemoteModeId;
  tab: AppTab;
  onClose: () => void;
  onSelectRemoteMode: (mode: RemoteModeId) => void;
  onSelect: (tab: MainAppTab) => void;
}

const remoteModeLabels: Record<RemoteModeId, string> = {
  standard: "Standard",
  youtube: "YouTube",
  kodi: "Kodi",
};

export function ModeSelector({
  modeTabs,
  onClose,
  onSelect,
  onSelectRemoteMode,
  remoteMode,
  tab,
  triggerRef,
}: ModeSelectorProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const activeModeRef = useRef<HTMLButtonElement>(null);
  const invokingRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const invoker = triggerRef?.current ?? document.activeElement;
    if (invoker instanceof HTMLElement && !menuRef.current?.contains(invoker)) {
      invokingRef.current = invoker;
    }
    (activeModeRef.current ?? menuRef.current?.querySelector("button"))?.focus({
      preventScroll: true,
    });
  }, [triggerRef]);
  const restoreFocus = () => {
    invokingRef.current?.focus({ preventScroll: true });
  };
  const dismiss = () => {
    restoreFocus();
    onClose();
  };
  return (
    <>
      <button
        className="mode-selector-scrim"
        type="button"
        aria-label="Close mode selector"
        tabIndex={-1}
        onClick={dismiss}
      />
      <div
        ref={menuRef}
        className="mode-selector-popover"
        role="menu"
        tabIndex={-1}
        aria-label="Change mode"
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            event.stopPropagation();
            dismiss();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
            return;
          }
          const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (!direction && event.key !== "Home" && event.key !== "End") {
            return;
          }
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'),
          );
          if (!items.length) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[
            event.key === "Home" || (index < 0 && direction === 1)
              ? 0
              : event.key === "End" || (index < 0 && direction === -1)
                ? items.length - 1
                : (index + direction + items.length) % items.length
          ]?.focus();
        }}
      >
        {modeTabs.map(({ id, label, ariaLabel, Icon }) => (
          <Fragment key={id}>
            <button
              ref={tab === id ? activeModeRef : undefined}
              role="menuitemradio"
              type="button"
              tabIndex={-1}
              aria-checked={tab === id}
              aria-label={ariaLabel}
              className={tab === id ? "active" : ""}
              onClick={() => {
                restoreFocus();
                onSelect(id);
              }}
            >
              <Icon aria-hidden="true" />
              <span>{label}</span>
            </button>
            {id === "remote" && (
              <div className="mode-selector-remote-modes" role="group" aria-label="Remote mode">
                {remoteModeIds.map((mode) => (
                  <button
                    key={mode}
                    role="menuitemradio"
                    type="button"
                    tabIndex={-1}
                    aria-checked={remoteMode === mode}
                    aria-label={`${remoteModeLabels[mode]} remote`}
                    className={remoteMode === mode ? "active" : ""}
                    onClick={() => {
                      restoreFocus();
                      onSelectRemoteMode(mode);
                    }}
                  >
                    {remoteModeLabels[mode]}
                  </button>
                ))}
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </>
  );
}

interface CompactModeSelectorButtonProps {
  activeMode: ModeDefinition;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  isOpen: boolean;
  onToggle: () => void;
}

export function CompactModeSelectorButton({
  activeMode,
  buttonRef,
  isOpen,
  onToggle,
}: CompactModeSelectorButtonProps) {
  const ActiveModeIcon = activeMode.Icon;
  return (
    <button
      ref={buttonRef}
      className="compact-mode-button"
      type="button"
      aria-expanded={isOpen}
      aria-haspopup="menu"
      aria-label="Change mode"
      data-introduction-target="navigation"
      title={`Change mode (${activeMode.label})`}
      onClick={onToggle}
    >
      <ActiveModeIcon aria-hidden="true" />
      <ChevronDown aria-hidden="true" />
    </button>
  );
}
