/**
 * The CREATE text of a SQL relation in its details window: the text the
 * catalog rebuilds, with Copy. It reads after the description, so a refused object fails once,
 * above; a refused CREATE read says why here and the other sections stay.
 */

import type { ReadSignal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { Button } from '@renderer/primitives/form/button';
import { MdContentCopy } from 'react-icons/md';
import { Definition, Section } from './detailsParts';

export interface DdlSectionApi {
  ddl: ReadSignal<{ text: string; truncated: boolean } | null>;
  ddlProblem: ReadSignal<string | null>;
  ddlLoading: ReadSignal<boolean>;
  copyDdl(): void;
}

export function DdlSection({ api, testId }: { api: DdlSectionApi; testId: string }) {
  const ddl = useValue(api.ddl);
  const problem = useValue(api.ddlProblem);
  const loading = useValue(api.ddlLoading);
  return (
    <Section
      title="CREATE text"
      testId={testId}
      // Copy in the section's head, not on a line of its own above the text.
      action={
        ddl && !problem ? (
          <Button size="2xs" variant="ghost" onClick={api.copyDdl} data-testid={`${testId}-copy`}>
            <MdContentCopy size={11} />
            Copy
          </Button>
        ) : undefined
      }
    >
      {problem ? (
        <p className="m-0 text-xs text-foreground-tertiary">Unavailable: {problem}</p>
      ) : ddl ? (
        <Definition definition={{ state: 'available', ...ddl }} tall />
      ) : (
        <p className="m-0 text-xs text-foreground-tertiary">{loading ? 'Loading…' : 'None'}</p>
      )}
    </Section>
  );
}
