import { IFilterComp, IFilterParams, IDoesFilterPassParams } from 'ag-grid-community';

// Community-compatible checkbox filter. No AG Grid Enterprise dependency.
export class AnalysisValueFilter implements IFilterComp {
  private params!: IFilterParams & { values?: (row: any) => string[]; all?: boolean; options?: string[] };
  private selected = new Set<string>();
  private root = document.createElement('div');
  private choices = document.createElement('div');
  private search = document.createElement('input');

  init(params: IFilterParams): void {
    this.params = params;
    this.root.style.cssText = 'padding:10px;min-width:230px;max-width:360px';
    this.search.placeholder = 'Optionen suchen';
    this.search.setAttribute('aria-label', 'Optionen suchen');
    this.search.style.cssText = 'width:100%;box-sizing:border-box;margin-bottom:8px';
    this.search.addEventListener('input', () => this.refresh());
    const hint = document.createElement('div');
    hint.textContent = this.params.all ? 'Alle gewählten Merkmale (UND)' : 'Mindestens eine Auswahl (ODER)';
    hint.style.cssText = 'font-size:12px;margin-bottom:6px';
    this.choices.style.cssText = 'max-height:260px;overflow:auto';
    const clear = document.createElement('button');
    clear.type = 'button'; clear.textContent = 'Zurücksetzen';
    clear.addEventListener('click', () => { this.selected.clear(); this.refresh(); this.params.filterChangedCallback(); });
    this.root.append(this.search, hint, this.choices, clear);
    this.refresh();
  }

  getGui(): HTMLElement { return this.root; }
  afterGuiAttached(): void { this.refresh(); }
  onNewRowsLoaded(): void { this.refresh(); }
  isFilterActive(): boolean { return this.selected.size > 0; }
  getModel(): any { return this.isFilterActive() ? { values: Array.from(this.selected) } : null; }
  setModel(model: { values?: string[] } | null): void { this.selected = new Set(model?.values || []); this.refresh(); }

  private values(node: any): string[] {
    const raw = this.params.values ? this.params.values(node.data) : [this.params.valueGetter(node)];
    const values = raw.filter(v => v !== null && v !== undefined && String(v).trim() !== '').map(String);
    return values.length ? values : ['(Leer)'];
  }

  doesFilterPass(params: IDoesFilterPassParams): boolean {
    if (!this.isFilterActive()) return true;
    const values = this.values(params.node);
    const selected = Array.from(this.selected);
    return this.params.all ? selected.every(v => values.includes(v)) : selected.some(v => values.includes(v));
  }

  private refresh(): void {
    if (!this.params) return;
    const values = new Set<string>([...this.selected, ...(this.params.options || [])]);
    this.params.api.forEachNode(node => { if (node.data) this.values(node).forEach(v => values.add(v)); });
    this.choices.replaceChildren();
    const search = this.search.value.toLocaleLowerCase();
    Array.from(values).sort((a,b) => a.localeCompare(b, 'de-CH')).filter(v => v.toLocaleLowerCase().includes(search)).forEach(value => {
      const label = document.createElement('label'); label.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 0;white-space:normal';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = this.selected.has(value);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.selected.add(value); else this.selected.delete(value);
        this.params.filterChangedCallback();
      });
      label.append(checkbox, document.createTextNode(value)); this.choices.append(label);
    });
  }
}
