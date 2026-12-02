/**
 * Per-form registry of field labels and the error messages the fields actually display, so
 * `FormErrorSummary` can say "Selling price: Enter an amount." instead of repeating raw schema messages.
 * Keyed by the form's `control` object (one registry per form instance).
 */
import * as React from "react";

export interface FieldSummaryEntry {
  label?: string;
  message?: string;
}

export class FieldRegistry {
  private readonly entries = new Map<string, FieldSummaryEntry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  get(name: string): FieldSummaryEntry | undefined {
    return this.entries.get(name);
  }

  set(name: string, entry: FieldSummaryEntry): void {
    this.entries.set(name, entry);
    this.emit();
  }

  remove(name: string, entry: FieldSummaryEntry): void {
    if (this.entries.get(name) !== entry) return;
    this.entries.delete(name);
    this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private emit(): void {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}

const registries = new WeakMap<object, FieldRegistry>();

export function getFieldRegistry(control: object): FieldRegistry {
  let registry = registries.get(control);
  if (!registry) {
    registry = new FieldRegistry();
    registries.set(control, registry);
  }
  return registry;
}

/** Publishes a field's label (when it is plain text) and its displayed error message. */
export function useFieldSummaryEntry(
  control: object,
  name: string,
  label: React.ReactNode,
  message: string | undefined,
): void {
  const labelText = typeof label === "string" ? label : undefined;
  React.useEffect(() => {
    const registry = getFieldRegistry(control);
    const entry: FieldSummaryEntry = { label: labelText, message };
    registry.set(name, entry);
    return () => registry.remove(name, entry);
  }, [control, name, labelText, message]);
}
