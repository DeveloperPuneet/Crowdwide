const User = require('../models/User');
const { debitWaves } = require('../services/waves');
const catalog = require('../services/cosmeticsCatalog');

const byId = (id) => catalog.find((item) => item.id === String(id || ''));
const reservationFilter = (userId, cosmeticId) => ({
  _id: userId,
  ownedCosmetics: { $not: { $elemMatch: { cosmeticId } } }
});
const grant = (cosmeticId, source) => ({
  cosmeticId, acquiredAt: new Date(), source
});

exports.store = async (req, res) => {
  const user = await User.findById(req.session.user.id).select('wavesBalance ownedCosmetics equippedAvatarCosmetic equippedBannerCosmetic').lean();
  if (!user) return res.redirect('/dashboard');
  res.render('pages/store', { title: 'Crowdwide Store', pagePath: '/store', noIndex: true, catalog, storeUser: user });
};

exports.purchase = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  if (!item) {
    req.session.flash = { type: 'error', message: 'That cosmetic is not available.' };
    return res.redirect('/store');
  }
  let reserved = false;
  try {
    const result = await User.updateOne(reservationFilter(req.session.user.id, item.id), {
      $push: { ownedCosmetics: grant(item.id, 'purchase') }
    });
    if (!result.modifiedCount) throw new Error('You already own this cosmetic.');
    reserved = true;
    await debitWaves({
      userId: req.session.user.id, amount: item.price,
      description: `Crowdwide Store: ${item.name}`, reason: 'Cosmetic purchase',
      referenceType: 'cosmetic', referenceId: item.id
    });
    req.session.flash = { type: 'success', message: `${item.name} added to your collection. Equip it whenever you're ready.` };
  } catch (error) {
    if (reserved) await User.updateOne({ _id: req.session.user.id }, { $pull: { ownedCosmetics: { cosmeticId: item.id, source: 'purchase' } } }).catch(() => {});
    req.session.flash = { type: 'error', message: /insufficient|temporarily|already own|not found/i.test(error.message) ? error.message : 'The purchase could not be completed. Please try again.' };
  }
  return res.redirect('/store');
};

exports.gift = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  const username = String(req.body.recipientUsername || '').trim().toLowerCase().replace(/^@/, '');
  if (!item || !/^[a-z0-9_]{3,24}$/.test(username)) {
    req.session.flash = { type: 'error', message: 'Choose a valid cosmetic and recipient username.' };
    return res.redirect('/store');
  }
  let recipientId = null;
  let reserved = false;
  try {
    const recipient = await User.findOne({ username }).select('_id');
    if (!recipient) throw new Error('No account was found with that username.');
    recipientId = recipient._id;
    if (String(recipientId) === String(req.session.user.id)) throw new Error('You cannot gift a cosmetic to yourself.');
    const result = await User.updateOne(reservationFilter(recipientId, item.id), {
      $push: { ownedCosmetics: grant(item.id, 'gift') }
    });
    if (!result.modifiedCount) throw new Error('That person already owns this cosmetic.');
    reserved = true;
    await debitWaves({
      userId: req.session.user.id, amount: item.price,
      description: `Gift: ${item.name}`, reason: `Cosmetic gift to @${username}`,
      relatedUserId: recipientId, referenceType: 'cosmetic-gift', referenceId: item.id
    });
    req.session.flash = { type: 'success', message: `${item.name} was gifted to @${username}!` };
  } catch (error) {
    if (reserved && recipientId) await User.updateOne({ _id: recipientId }, { $pull: { ownedCosmetics: { cosmeticId: item.id, source: 'gift' } } }).catch(() => {});
    req.session.flash = { type: 'error', message: /insufficient|temporarily|already owns|yourself|username|account/i.test(error.message) ? error.message : 'The gift could not be completed. Please try again.' };
  }
  return res.redirect('/store');
};

exports.equip = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  if (!item) {
    req.session.flash = { type: 'error', message: 'That cosmetic is not available.' };
    return res.redirect('/store');
  }
  const field = item.type === 'avatar' ? 'equippedAvatarCosmetic' : 'equippedBannerCosmetic';
  const user = await User.findOneAndUpdate(
    { _id: req.session.user.id, 'ownedCosmetics.cosmeticId': item.id },
    { $set: { [field]: item.id } }, { new: true }
  ).select('_id');
  req.session.flash = user
    ? { type: 'success', message: `${item.name} is now equipped.` }
    : { type: 'error', message: 'Purchase this cosmetic before equipping it.' };
  return res.redirect('/store');
};

exports.unequip = async (req, res) => {
  const type = req.body.type === 'banner' ? 'banner' : 'avatar';
  await User.updateOne({ _id: req.session.user.id }, {
    $set: { [type === 'avatar' ? 'equippedAvatarCosmetic' : 'equippedBannerCosmetic']: '' }
  });
  req.session.flash = { type: 'success', message: 'Cosmetic unequipped.' };
  return res.redirect('/store');
};
