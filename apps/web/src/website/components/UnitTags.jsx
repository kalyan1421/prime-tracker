/** The panel a tenant's mark sits on: white, as most logos are dark artwork, or dark for the few that are pale. */
export const logoGround = (unit) => (unit?.logoDark === true ? 'bg-[#1d2a33]' : 'bg-white')
