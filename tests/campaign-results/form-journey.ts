import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { fresh, newsletter } from './agent-newsletter'

export const list = 'newsletter'
export const names = {
  draft: 'mango.forms.draft', review: 'mango.forms.review', publish: 'mango.forms.publish',
  measure: 'mango.forms.measure', remove: 'mango.forms.unpublish',
}
export const scopes = {
  draft: 'forms:write', review: 'forms:inspect', publish: 'forms:publish', measure: 'forms:measure', remove: 'forms:unpublish',
}
export const automatic = { id:'all', class:'*', do:'autonomous' }
export const approval = { id:'sign', class:'external', do:'approval', approver:['sponsor'], wait:'PT1H' }
export const reference = ({form_id, revision_id}) => ({list, form_id, revision_id})
export const publication = form => ({ ...reference(form), review_digest:form.review_digest, ...fresh() })
export const campaign = (journey) => newsletter([],journey,{ challenge:true })

export async function formDesk(site, slug = 'orchard-days') {
  const image_base64 = await readFile('tests/support/campaign-asset-images/synthetic-mango-1.jpg','base64')
  const copy = { list, slug, template:'event', title:'Orchard days', description:'Notes from the orchard.',
    privacy_url:'https://orchard.example.test/privacy' }
  const create = { ...copy, image_base64, ...fresh() }
  const call = (action, args) => site.call(names[action],args,scopes[action])
  const tool = (action, args) => site.tool(names[action],args,scopes[action])
  const review = () => tool('review',{list,slug})
  const revise = (form,title = 'Spring orchard days') => tool('draft',{...copy, ...reference(form), title, ...fresh()})
  const measure = form => tool('measure',{list,form_id:form.form_id})
  const pageUrl = site.origin + '/join/' + slug
  const headers = { Origin:site.origin,'CF-Connecting-IP':'192.0.2.77','Content-Type':'application/json' }
  const page = () => site.request(pageUrl,{headers})
  const info = async () => {
    const response = await site.request(pageUrl + '/info',{headers})
    expect(response.status).toBe(200)
    return response.json()
  }
  const submit = async (email, disclosure, extra = {}) => {
    const response = await site.request(pageUrl,{method:'POST', headers, body:JSON.stringify({
      email, disclosure, consent:true, 'cf-turnstile-response':crypto.randomUUID(), ...extra,
    })})
    await response.body?.cancel()
    return response.status
  }
  const capture = async email => {
    // Keep the actual confirmation mail pacing in force.
    await wait(650)
    const before = site.edge.sends.length
    expect(await submit(email,(await info()).info.disclosure)).toBe(202)
    expect(site.edge.sends.length).toBe(before+1)
    const text = site.edge.sends.at(-1).body.content.find(part => part.type === 'text/plain').value
    const link = text.match(/https:\/\/\S+\/consent\/confirm\/\S+/)?.[0]
    expect(Boolean(link && new URL(link).origin === site.origin)).toBe(true)
    return async (method = 'POST') => {
      const response = await site.request(link,{ method,headers,...(method === 'POST' ? {body:JSON.stringify({confirm:true})} : {}) })
      await response.body?.cancel()
      return response.status
    }
  }
  return { create, call, tool, review, revise, measure, pageUrl, page, info, submit, capture }
}
