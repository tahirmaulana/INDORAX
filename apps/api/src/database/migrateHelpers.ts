export const MIGRATION_FILENAME_PATTERN = /^\d+_.+\.sql$/;

export function selectMigrationFilenames(entries: string[]): string[] {
  return entries
    .filter((entry) => MIGRATION_FILENAME_PATTERN.test(entry))
    .sort((left, right) => left.localeCompare(right, 'en'));
}

export function stripTransactionWrapper(sql: string): string {
  const withoutBegin = sql
    .trim()
    .replace(/^\s*BEGIN\s*;\s*/i, '');
  const stripped = withoutBegin
    .replace(/\s*COMMIT\s*;\s*$/i, '')
    .trim();

  if (!stripped) {
    throw new Error('Migration SQL file is empty');
  }

  return stripped;
}

export type MigrationAction = 'skip' | 'baseline' | 'apply';

export interface MigrationPlanItem {
  filename: string;
  action: MigrationAction;
}

export function planMigrations(
  filenames: string[],
  recorded: ReadonlySet<string>,
  alreadyPresent: ReadonlySet<string>
): MigrationPlanItem[] {
  return filenames.map((filename) => {
    if (recorded.has(filename)) {
      return { filename, action: 'skip' };
    }

    if (alreadyPresent.has(filename)) {
      return { filename, action: 'baseline' };
    }

    return { filename, action: 'apply' };
  });
}
