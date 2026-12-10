import { inputBase } from "@/components/ui/Field";

// Campos de los formularios de filtros (GET). Los usan el marketplace del agente y la
// lista de solicitudes del administrador, para que se vean y se comporten igual.

export function SelectFilter({
  name,
  label,
  options,
  value,
  allLabel = "Todos",
}: {
  name: string;
  label: string;
  options: Record<string, string>;
  value?: string;
  allLabel?: string;
}) {
  return (
    <label className="text-sm">
      <span className="mb-1.5 block font-medium">{label}</span>
      <select name={name} defaultValue={value ?? ""} className={inputBase}>
        <option value="">{allLabel}</option>
        {Object.entries(options).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TextFilter({
  name,
  label,
  value,
  placeholder,
}: {
  name: string;
  label: string;
  value?: string;
  placeholder?: string;
}) {
  return (
    <label className="text-sm">
      <span className="mb-1.5 block font-medium">{label}</span>
      <input name={name} defaultValue={value ?? ""} placeholder={placeholder} className={inputBase} />
    </label>
  );
}

export function NumberFilter({ name, label, value }: { name: string; label: string; value?: string }) {
  return (
    <label className="text-sm">
      <span className="mb-1.5 block font-medium">{label}</span>
      <input name={name} type="number" min={0} defaultValue={value ?? ""} className={`${inputBase} w-28`} />
    </label>
  );
}
