// Cosmetic products are deliberately server-defined: clients can never submit a price or effect payload.
module.exports = [
  { id: 'avatar-bloom', name: 'Bloomlight', type: 'avatar', category: 'Nature', price: 120, rarity: 'Rare', description: 'A living floral halo with drifting petals.', effect: 'bloom' },
  { id: 'avatar-ember', name: 'Ember Crown', type: 'avatar', category: 'Elemental', price: 160, rarity: 'Epic', description: 'A sculpted ember ring with warm sparks.', effect: 'ember' },
  { id: 'avatar-forest', name: 'Ancient Grove', type: 'avatar', category: 'Nature', price: 180, rarity: 'Epic', description: 'A lush woodland frame with layered leaves.', effect: 'forest' },
  { id: 'avatar-dragon', name: 'Dragon Soul', type: 'avatar', category: 'Mythic', price: 320, rarity: 'Mythic', description: 'A mythical dragon-inspired aura.', effect: 'dragon' },
  { id: 'banner-aurora', name: 'Aurora Falls', type: 'banner', category: 'Atmosphere', price: 220, rarity: 'Epic', description: 'An animated northern-light canopy for your banner.', effect: 'aurora' },
  { id: 'banner-inferno', name: 'Inferno Rift', type: 'banner', category: 'Elemental', price: 260, rarity: 'Epic', description: 'A deep, cinematic flame treatment for your banner.', effect: 'inferno' },
  { id: 'banner-dragon', name: 'Wyrm Dominion', type: 'banner', category: 'Mythic', price: 380, rarity: 'Mythic', description: 'A dramatic dragon-scale atmosphere with glowing highlights.', effect: 'wyrm' }
];
