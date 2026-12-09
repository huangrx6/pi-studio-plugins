import { Fragment, type ReactNode } from 'react';
import * as ContextMenuPrimitive from '@radix-ui/react-context-menu';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight, type LucideIcon } from 'lucide-react';

export type MenuLeaf = {
  id: string;
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  /** Present (true or false) turns the row into a radio item with a check slot. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
};
export type MenuParent = { id: string; label: string; icon?: LucideIcon; disabled?: boolean; sub: MenuLeaf[] };
export type MenuNode = MenuLeaf | MenuParent;
/** Groups are separated by a divider. */
export type MenuGroups = MenuNode[][];

type MenuNamespace = {
  Separator: typeof ContextMenuPrimitive.Separator;
  Sub: typeof ContextMenuPrimitive.Sub;
  SubTrigger: typeof ContextMenuPrimitive.SubTrigger;
  SubContent: typeof ContextMenuPrimitive.SubContent;
  Item: typeof ContextMenuPrimitive.Item;
};

function renderGroups(ns: MenuNamespace, groups: MenuGroups, onSelect: (id: string) => void): ReactNode {
  return groups.map((group, index) => (
    <Fragment key={index}>
      {index > 0 && <ns.Separator className="context-menu-sep" />}
      {group.map(node => {
        const Icon = node.icon;
        if ('sub' in node) {
          return (
            <ns.Sub key={node.id}>
              <ns.SubTrigger className="context-menu-item context-menu-subtrigger" disabled={node.disabled}>
                {Icon && <Icon size="var(--icon-sm)" aria-hidden="true" />}
                <span className="context-menu-label">{node.label}</span>
                <ChevronRight size="var(--icon-xs)" className="context-menu-chevron" aria-hidden="true" />
              </ns.SubTrigger>
              <ns.SubContent className="notes-context-menu context-menu-subcontent" sideOffset={4}>
                {renderGroups(ns, [node.sub], onSelect)}
              </ns.SubContent>
            </ns.Sub>
          );
        }
        const checkable = node.checked !== undefined;
        return (
          <ns.Item
            key={node.id}
            role={checkable ? 'menuitemradio' : undefined}
            aria-checked={checkable ? node.checked : undefined}
            className={`context-menu-item${node.danger ? ' is-danger' : ''}`}
            disabled={node.disabled}
            onSelect={() => onSelect(node.id)}
          >
            {Icon && <Icon size="var(--icon-sm)" aria-hidden="true" />}
            <span className="context-menu-label">{node.label}</span>
            {node.shortcut && <kbd className="context-menu-shortcut">{node.shortcut}</kbd>}
            {checkable && <span className="context-menu-check-slot">{node.checked && <Check size="var(--icon-xs)" aria-hidden="true" />}</span>}
          </ns.Item>
        );
      })}
    </Fragment>
  ));
}

/** Right-click menu. The child element becomes the trigger; positioning is handled by Radix. */
export function TreeContextMenu({ groups, onSelect, onOpenChange, children }: {
  groups: MenuGroups;
  onSelect: (id: string) => void;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <ContextMenuPrimitive.Root onOpenChange={onOpenChange}>
      <ContextMenuPrimitive.Trigger asChild>{children}</ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content className="notes-context-menu" onCloseAutoFocus={event => event.preventDefault()}>
          {renderGroups(ContextMenuPrimitive, groups, onSelect)}
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

/** Button-opened menu ("more" in the toolbar). */
export function MoreMenu({ groups, onSelect, children }: {
  groups: MenuGroups;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>{children}</DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content className="notes-context-menu" align="end" sideOffset={6}>
          {renderGroups(DropdownMenuPrimitive, groups, onSelect)}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
