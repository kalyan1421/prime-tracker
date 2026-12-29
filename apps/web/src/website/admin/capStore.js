import { useStoredSection } from '../context/ContentContext'
import { useSaveSection, useStableSection } from './sectionStore'

const SECTION = 'cap_listings'

/** The CAP / NNN listings and settings: what is stored, over the set the website shipped with. */
export const useCapSection = () => useStableSection(SECTION)

/** Whether the section has ever been saved. Until it is, the shipped set is what visitors see. */
export const useCapSectionStored = () => useStoredSection(SECTION) !== null

export const useSaveCapSection = () => useSaveSection(SECTION)
