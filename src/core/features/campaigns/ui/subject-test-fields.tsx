import { Field } from '@/core/app/client/ui/validation-form';
import { subjectTestLineSchema, type SubjectTest } from '../subject-test';
import { subjectTestSampleSize } from '../subject-test-statistics';

export function SubjectTestFields({test, subject, onChange}: {
  test?: SubjectTest | null;
  subject: string;
  onChange: (value: SubjectTest | null) => void;
}) {
  const enable = () => onChange({
    subjects: [subjectTestLineSchema.safeParse(subject).success ? subject.trim() : '', ''],
    audiencePercent: 20,
    durationMinutes: 60,
    minimumClickPercent: 5,
    baselineClickPercent: 5,
    minimumDetectableEffect: 5,
    defaultVariant: 0,
  });
  const required = test ? subjectTestSampleSize(test) : undefined;
  return <fieldset className="composition-fieldset subject-test-fields">
    <legend>Subject-line A/B test</legend>
    <label className="subject-test-toggle"><input type="checkbox" checked={Boolean(test)} onChange={event => event.target.checked ? enable() : onChange(null)} /> Run a subject-line test</label>
    {test && <>
      <p>Use one email step with click tracking and a trackable link. Mango splits the test audience as evenly as possible across the subject lines.</p>
      {test.subjects.map((line, index) => {
        const label = `Subject line ${index + 1}`;
        return <div className="subject-test-line" key={index}>
          <label>{label}<Field name={`subjectTest.subjects.${index}`} label={label} required validate={() => {
            const parsed = subjectTestLineSchema.safeParse(line);
            if (!parsed.success) return parsed.error.issues[0].message;
            if (test.subjects.some((other, otherIndex) => otherIndex !== index && other.trim() === parsed.data)) return 'Enter distinct subject lines.';
          }}><input value={line} maxLength={250} onChange={event => onChange({
            ...test, subjects: test.subjects.map((previous, otherIndex) => otherIndex === index ? event.target.value : previous),
          })} /></Field></label>
          {test.subjects.length > 2 && <button className="text-link" type="button" aria-label={`Remove ${label.toLowerCase()}`} onClick={() => onChange({
            ...test, subjects: test.subjects.filter((_, otherIndex) => otherIndex !== index),
            defaultVariant: test.defaultVariant === index ? 0 : test.defaultVariant - Number(test.defaultVariant > index),
          })}>Remove</button>}
        </div>;
      })}
      {test.subjects.length < 8 && <button className="secondary-action" type="button" onClick={() => onChange({...test, subjects: [...test.subjects, '']})}>Add subject line</button>}
      <label>Test audience share (%)<Field name="subjectTest.audiencePercent" label="Test audience share (%)" required>
        <input type="number" min={1} max={99} step={1} value={test.audiencePercent || ''} onChange={event => onChange({...test, audiencePercent: event.target.valueAsNumber || 0})} />
      </Field></label>
      <label>Test duration (minutes)<Field name="subjectTest.durationMinutes" label="Test duration (minutes)" required>
        <input type="number" min={1} max={43200} step={1} value={test.durationMinutes || ''} onChange={event => onChange({...test, durationMinutes: event.target.valueAsNumber || 0})} />
      </Field></label>
      <label>Minimum click rate (%)<Field name="subjectTest.minimumClickPercent" label="Minimum click rate (%)" required validate={() => test.minimumClickPercent > 0 ? undefined : 'Enter a click rate above zero.'}>
        <input type="number" min={0} max={100} step="any" value={test.minimumClickPercent || ''} onChange={event => onChange({...test, minimumClickPercent: event.target.valueAsNumber || 0})} />
      </Field></label>
      <fieldset className="composition-fieldset">
        <legend>Sample-size calculator</legend>
        <label>Expected baseline click rate (%)<Field name="subjectTest.baselineClickPercent" label="Expected baseline click rate (%)" required>
          <input type="number" min={0.01} max={99.99} step="any" value={test.baselineClickPercent ?? ''}
            onChange={event => onChange({...test, baselineClickPercent: event.target.value === '' ? undefined : event.target.valueAsNumber})} />
        </Field></label>
        <label>Minimum detectable effect (percentage points)<Field name="subjectTest.minimumDetectableEffect" label="Minimum detectable effect (percentage points)" required validate={() =>
          (test.baselineClickPercent ?? 0) + (test.minimumDetectableEffect ?? 0) >= 100
            ? 'The baseline click rate plus the minimum detectable effect must be below 100%.' : undefined}>
          <input type="number" min={0.01} max={99.98} step="any" value={test.minimumDetectableEffect ?? ''}
            onChange={event => onChange({...test, minimumDetectableEffect: event.target.value === '' ? undefined : event.target.valueAsNumber})} />
        </Field></label>
        <p>Estimates use 80% power per comparison for the lift you enter, allowing for all subject pairs at 95% confidence.</p>
        <output aria-label="Required sample size">{required === undefined
          ? 'Enter a valid baseline click rate and effect to calculate the sample size.'
          : `${required.toLocaleString()} accepted emails per subject (${(required * test.subjects.length).toLocaleString()} across the test).`}</output>
      </fieldset>
      <label>Default subject line<Field name="subjectTest.defaultVariant" label="Default subject line" required>
        <select value={test.defaultVariant} onChange={event => onChange({...test, defaultVariant: Number(event.target.value)})}>
          {test.subjects.map((line, index) => <option key={index} value={index}>{`${index + 1}. ${line.trim() || 'Empty subject line'}`}</option>)}
        </select>
      </Field></label>
    </>}
  </fieldset>;
}
