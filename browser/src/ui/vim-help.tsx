import { useEffect, useRef } from "react";
import { Box, Text } from "@zenbu-labs/pixel";
import type { NodeHandle } from "@zenbu-labs/pixel";
import { VIM_SHORTCUT_GROUPS } from "../vim/controller";
import type { VimShortcutGroup } from "../vim/controller";
import { Backdrop } from "./modals";
import { IconButton } from "./settings/controls";
import type { Theme } from "./theme";
import type { ChromeLayout, VimHelpView } from "./types";

const WHEEL_TICK_REMS = 2.5;

export function VimHelpDialog({
  view,
  layout,
  theme,
  onClose,
}: {
  view: VimHelpView;
  layout: ChromeLayout;
  theme: Theme;
  onClose(): void;
}) {
  const rem = layout.rem;
  const width = Math.round(Math.min(layout.width - rem * 2, rem * 52));
  const twoColumn = width >= rem * 42;
  const areaTop = layout.toolbarHeight;
  const areaHeight = layout.height - areaTop;
  const height = Math.round(
    Math.min(areaHeight - rem * 1.5, twoColumn ? rem * 35.5 : rem * 54),
  );
  const top = Math.round(areaTop + Math.max(rem * 0.5, (areaHeight - height) / 2));
  const left = Math.round((layout.width - width) / 2);

  const scrollBox = useRef<NodeHandle | null>(null);
  const scrollOffset = useRef(0);
  const scrollMax = useRef(Infinity);

  useEffect(() => {
    if (view.seq === 0) return;
    const next = Math.min(
      Math.max(0, scrollOffset.current + view.step * rem * 2.2),
      scrollMax.current,
    );
    scrollOffset.current = next;
    scrollBox.current?.scrollTo(next, true);
  }, [view.seq, view.step, rem]);

  const leftGroups = [VIM_SHORTCUT_GROUPS[0]!, VIM_SHORTCUT_GROUPS[2]!];
  const rightGroups = [VIM_SHORTCUT_GROUPS[1]!, VIM_SHORTCUT_GROUPS[3]!];

  return (
    <>
      <Backdrop layout={layout} onClose={onClose} />
      <Box
        style={{
          position: "absolute",
          inset: { top, left },
          width,
          height,
          flexDirection: "column",
          background: theme.overlay,
          cornerRadius: rem * 0.6,
          border: { width: 1, color: theme.fieldBorder },
          overflow: "hidden",
        }}
        onClick={() => {}}
        onWheel={() => {}}
      >
        <Box
          style={{
            flexShrink: 0,
            alignItems: "center",
            padding: { left: rem * 1.35, right: rem * 1.1, top: rem * 0.9, bottom: rem * 0.8 },
            border: { bottom: [1, theme.hairline] },
          }}
        >
          <Text
            style={{
              flexGrow: 1,
              flexBasis: 0,
              fontSize: rem * 1.08,
              color: theme.fg,
              wrap: false,
              selectable: false,
            }}
          >
            Vim keyboard shortcuts
          </Text>
          <IconButton icon="close" rem={rem} theme={theme} onClick={onClose} />
        </Box>
        <Box
          ref={scrollBox}
          style={{
            flexGrow: 1,
            flexBasis: 0,
            flexDirection: twoColumn ? "row" : "column",
            gap: twoColumn ? rem * 1.5 : rem * 1,
            padding: { left: rem * 1.35, right: rem * 1.35, top: rem * 0.9, bottom: rem * 0.9 },
            overflow: "scroll",
          }}
          onScroll={(event) => {
            scrollMax.current = event.max;
            scrollOffset.current = Math.min(scrollOffset.current, event.max);
          }}
          onWheel={(event) => {
            if (event.mods.ctrl) return;
            const delta = event.precise
              ? event.deltaY
              : Math.sign(event.deltaY) * rem * WHEEL_TICK_REMS;
            scrollOffset.current = Math.min(
              Math.max(0, scrollOffset.current + delta),
              scrollMax.current,
            );
            scrollBox.current?.scrollTo(scrollOffset.current, !event.precise);
          }}
        >
          {twoColumn ? (
            <>
              <GroupColumn groups={leftGroups} rem={rem} theme={theme} />
              <GroupColumn groups={rightGroups} rem={rem} theme={theme} />
            </>
          ) : (
            <GroupColumn groups={VIM_SHORTCUT_GROUPS} rem={rem} theme={theme} />
          )}
        </Box>
        <Box
          style={{
            flexShrink: 0,
            alignItems: "center",
            padding: { left: rem * 1.35, right: rem * 1.35, top: rem * 0.55, bottom: rem * 0.55 },
            border: { top: [1, theme.hairline] },
          }}
        >
          <Text
            style={{
              flexGrow: 1,
              flexBasis: 0,
              fontSize: rem * 0.78,
              color: theme.muted,
              wrap: false,
              ellipsis: true,
              selectable: false,
            }}
          >
            Count prefixes repeat actions (e.g. 3j, 2gi, 2gt) · Hints: a–z filter, Backspace undo, Esc cancel
          </Text>
        </Box>
      </Box>
    </>
  );
}

function GroupColumn({
  groups,
  rem,
  theme,
}: {
  groups: readonly VimShortcutGroup[];
  rem: number;
  theme: Theme;
}) {
  return (
    <Box style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column", gap: rem * 0.95 }}>
      {groups.map((group) => (
        <Box key={group.title} style={{ flexDirection: "column", gap: rem * 0.2 }}>
          <Text
            style={{
              fontSize: rem * 0.82,
              color: theme.accent,
              padding: { bottom: rem * 0.2 },
              wrap: false,
              selectable: false,
            }}
          >
            {group.title}
          </Text>
          {group.items.map((item) => (
            <Box
              key={item.keys.join("/")}
              style={{
                height: rem * 1.62,
                alignItems: "center",
                gap: rem * 0.5,
              }}
            >
              <Box style={{ width: rem * 5.8, flexShrink: 0, alignItems: "center", gap: rem * 0.25 }}>
                {item.keys.map((key, idx) => (
                  <Box key={key} style={{ alignItems: "center", gap: rem * 0.22 }}>
                    {idx > 0 && (
                      <Text style={{ fontSize: rem * 0.74, color: theme.muted, wrap: false, selectable: false }}>
                        /
                      </Text>
                    )}
                    <KeyChip text={key} rem={rem} theme={theme} />
                  </Box>
                ))}
              </Box>
              <Text
                style={{
                  flexGrow: 1,
                  flexBasis: 0,
                  fontSize: rem * 0.86,
                  color: theme.fg,
                  wrap: false,
                  ellipsis: true,
                  selectable: false,
                }}
              >
                {item.label}
              </Text>
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  );
}

function KeyChip({ text, rem, theme }: { text: string; rem: number; theme: Theme }) {
  return (
    <Box
      style={{
        height: rem * 1.25,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        padding: { left: rem * 0.38, right: rem * 0.38 },
        cornerRadius: rem * 0.26,
        background: theme.field,
        border: { width: 1, color: theme.fieldBorder },
      }}
    >
      <Text style={{ fontSize: rem * 0.76, color: theme.fg, wrap: false, selectable: false }}>{text}</Text>
    </Box>
  );
}
