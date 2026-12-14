import { SHARE_UI_PERMISSIONS, type ShareUIPermission } from "@/lib/sharing/share-access-map";
import { shareLabels, sharePermissionLabels } from "@/share-ui/share-labels";
import { ShareRowSelect, type ShareRowSelectOption } from "@/share-ui/share-row-select";

type SharePermissionSelectProps = {
  value: ShareUIPermission | "none";
  onChange: (value: ShareUIPermission | "none") => void;
  disabled?: boolean;
  allowNone?: boolean;
  title?: string;
  className?: string;
  /** Defaults to Drive levels (includes comment). Pass Notes subset for Notes mode. */
  permissions?: readonly ShareUIPermission[];
};

export function SharePermissionSelect({
  value,
  onChange,
  disabled = false,
  allowNone = false,
  title,
  className,
  permissions = SHARE_UI_PERMISSIONS,
}: SharePermissionSelectProps) {
  const options: ShareRowSelectOption<ShareUIPermission | "none">[] = [
    ...(allowNone ? [{ value: "none" as const, label: shareLabels.noAccess, muted: true }] : []),
    ...permissions.map((permission) => ({
      value: permission,
      label: sharePermissionLabels[permission].label,
    })),
  ];
  const selectedLabel = options.find((option) => option.value === value)?.label;

  return (
    <ShareRowSelect
      value={value}
      options={options}
      disabled={disabled}
      title={title}
      className={className}
      aria-label={selectedLabel ?? title}
      onChange={onChange}
    />
  );
}
