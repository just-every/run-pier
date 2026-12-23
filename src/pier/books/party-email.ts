import type { State } from '../model';
import type { BookDocument } from './adapters/types';

/** Read when the document is sent, so no accounting job keeps a copy of the address. */
export function withPartyEmail(state: State, doc: BookDocument): BookDocument {
  const email = doc.party && state.parties.find(party => party.id === doc.party!.id)?.email;
  return email ? { ...doc, party: { ...doc.party!, email } } : doc;
}
