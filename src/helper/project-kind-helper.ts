export const PROJECT_KIND_OPTIONS = [  
  { value: 'ROAD_PROJECT', label: 'Strassenprojekt' },
  { value: 'STRUCTURES', label: 'Kunstbauten' },
  { value: 'SEWER_CONSTRUCTION', label: 'Kanalbau' },
  { value: 'SEWER_MAINTENANCE', label: 'Kanalsanierung' },
  { value: 'WATERBODY', label: 'Gewässerprojekt' },
  { value: 'UTILITY_CONSTRUCTION', label: 'Werkleitungsbau mit Instandstellung' },
  { value: 'THIRD_PARTY', label: 'Im Auftrag Dritter' },
  { value: 'OTHER', label: 'Übrige' }
];

// Legacy values remain readable in existing records.
const legacyLabels: Record<string, string> = {
  ROAD_NEW_REGIONAL: 'Strasse Überkommunal (Neu)',
  ROAD_NEW_COMMUNAL: 'Strasse Kommunal (Neu)',
  ROAD_MAINTENANCE_REGIONAL: 'Strasse Überkommunal (Unterhalt)',
  ROAD_MAINTENANCE_COMMUNAL: 'Strasse Kommunal (Unterhalt)',
  TRENCH_WITH_RESURFACING: 'Aufgrabung mit Belagsersatz'
};

export function projectKindLabel(value?: string): string {
  if (!value) return '';
  return PROJECT_KIND_OPTIONS.find(option => option.value === value)?.label ?? legacyLabels[value] ?? value;
}
