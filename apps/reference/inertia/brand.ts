// The system's own identity, read by the workspace and guest shells (#245): the company name
// shown until an appearance identity is saved, and the logo of its mark (null: the first
// letter of the name). Project-owned: the project creator writes it for each new system.
export const brand: { company: string; logo: string | null } = { company: 'أدولا', logo: null }
