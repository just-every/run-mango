export type MessageField =
  | { name: string; value: string; kind: 'hidden' }
  | { name: string; value: string; kind: 'text'; label: string; maxLength: number; autocomplete?: string }
  | { name: string; value: string; kind: 'textarea'; label: string; maxLength: number }
  | { name: string; value: string; kind: 'select'; label: string; options: { value: string; label: string }[] };

export type MessageForm = {
  action: string;
  button: string;
  fields?: MessageField[];
  submit?: { name: string; value: string };
  heading?: string;
  text?: string;
};

export function renderMessageForm(form: MessageForm, escape: (value: string) => string) {
  const fields = form.fields?.map(field => {
    const name = escape(field.name), value = escape(field.value);
    if (field.kind === 'hidden') return `<input type="hidden" name="${name}" value="${value}">`;
    if (field.kind === 'text') {
      const autocomplete = field.autocomplete ? ` autocomplete="${escape(field.autocomplete)}"` : '';
      return `<label>${escape(field.label)}<input type="text" name="${name}" value="${value}" maxlength="${field.maxLength}"${autocomplete}></label>`;
    }
    if (field.kind === 'textarea') {
      return `<label>${escape(field.label)}<textarea name="${name}" maxlength="${field.maxLength}" rows="2">
${value}</textarea></label>`;
    }
    const options = field.options.map(option => `<option value="${escape(option.value)}"${option.value === field.value ? ' selected' : ''}>${escape(option.label)}</option>`);
    return `<label>${escape(field.label)}<select name="${name}">${options.join('')}</select></label>`;
  }).join('') ?? '';
  const submit = form.submit ?? { name: 'confirm', value: 'true' };
  return `<form method="post" action="${escape(form.action)}">${form.heading ? `<h2>${escape(form.heading)}</h2>` : ''}${form.text ? `<p>${escape(form.text)}</p>` : ''}${fields}<button type="submit" name="${escape(submit.name)}" value="${escape(submit.value)}">${escape(form.button)}</button></form>`;
}
