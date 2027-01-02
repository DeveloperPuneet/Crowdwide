const crypto = require('crypto');
const mongoose = require('mongoose');
const sharp = require('sharp');
const User = require('../models/User');
const { AmbassadorTerm, Certificate } = require('../models/BrandAmbassadorCertificate');

const issueNumber = () => 'CW-BA-' + new Date().getUTCFullYear() + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();
const verifyCode = () => crypto.randomBytes(18).toString('hex').toUpperCase();
const safe = (value) => String(value || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const date = (value) => new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' });

function certificateSvg(cert, origin) {
  const duration = Math.max(0, Math.floor((new Date(cert.completedAt) - new Date(cert.appointedAt)) / 86400000));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1131" viewBox="0 0 1600 1131">
  <rect width="1600" height="1131" fill="#f8f7f2"/><rect x="34" y="34" width="1532" height="1063" rx="12" fill="none" stroke="#182b45" stroke-width="5"/><rect x="54" y="54" width="1492" height="1023" rx="8" fill="none" stroke="#c39b52" stroke-width="2"/>
  <text x="800" y="160" text-anchor="middle" font-family="Arial" font-size="38" letter-spacing="8" fill="#182b45">CROWDWIDE</text>
  <text x="800" y="285" text-anchor="middle" font-family="Georgia" font-size="64" fill="#182b45">Certificate of Participation</text>
  <text x="800" y="390" text-anchor="middle" font-family="Arial" font-size="28" fill="#555">This certificate is proudly presented to</text>
  <text x="800" y="500" text-anchor="middle" font-family="Georgia" font-size="66" font-weight="bold" fill="#182b45">${safe(cert.recipientName)}</text>
  <path d="M350 535H1250" stroke="#c39b52" stroke-width="2"/>
  <text x="800" y="620" text-anchor="middle" font-family="Arial" font-size="30" fill="#333">For participation as a ${safe(cert.roleTitle)}</text>
  <text x="800" y="680" text-anchor="middle" font-family="Arial" font-size="24" fill="#555">Appointment: ${safe(date(cert.appointedAt))}  ·  Completion: ${safe(date(cert.completedAt))}</text>
  <text x="800" y="735" text-anchor="middle" font-family="Arial" font-size="24" fill="#555">Duration: ${duration} days</text>
  <text x="350" y="890" font-family="Arial" font-size="23" fill="#182b45">${safe(cert.issuerName)}</text><text x="350" y="925" font-family="Arial" font-size="19" fill="#555">${safe(cert.issuerTitle)}</text>
  <text x="1250" y="890" text-anchor="end" font-family="Arial" font-size="21" fill="#182b45">Issue no. ${safe(cert.certificateNumber)}</text>
  <text x="1250" y="925" text-anchor="end" font-family="Arial" font-size="18" fill="#555">Verify: ${safe(origin)}/certificates/verify/${safe(cert.verificationCode)}</text>
  <text x="800" y="1010" text-anchor="middle" font-family="Arial" font-size="16" fill="#777">CrowdWide-issued participation certificate. Not an externally accredited qualification.</text></svg>`;
}

function makePdf(textLines) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = ['BT', '/F1 26 Tf', '70 760 Td', '(' + esc(textLines[0]) + ') Tj', '/F1 16 Tf', '0 -65 Td', '(' + esc(textLines[1]) + ') Tj', '0 -35 Td', '(' + esc(textLines[2]) + ') Tj', '0 -35 Td', '(' + esc(textLines[3]) + ') Tj', '0 -35 Td', '(' + esc(textLines[4]) + ') Tj', '0 -70 Td', '(' + esc(textLines[5]) + ') Tj', 'ET'].join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
  let pdf = '%PDF-1.4\n', offsets = [0];
  for (let i=0;i<objects.length;i++){ offsets.push(Buffer.byteLength(pdf)); pdf += `${i+1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  for(let i=1;i<offsets.length;i++) pdf += String(offsets[i]).padStart(10,'0')+' 00000 n \n';
  pdf += `trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

exports.adminPage = async (req,res) => {
  const [users, terms, certificates] = await Promise.all([
    User.find({ role: { $nin: ['admin', 'moderator'] } }).select('name email').sort({ name: 1 }).lean(),
    AmbassadorTerm.find().populate('user','name email').sort({ startedAt: -1 }).lean(),
    Certificate.find().sort({ issuedAt: -1 }).limit(100).lean()
  ]);
  res.render('pages/admin-ambassadors', { title:'Ambassador management', pagePath:'/admin/ambassadors', noIndex:true, users, terms, certificates, csrfToken: req.csrfToken() });
};

exports.appoint = async (req,res) => {
  const userId = String(req.body.userId || '');
  if (!mongoose.isValidObjectId(userId)) { req.session.flash={type:'error',message:'Select a valid account.'}; return res.redirect('/admin/ambassadors'); }
  const user = await User.findById(userId).select('name role');
  if (!user || ['admin','moderator'].includes(user.role)) { req.session.flash={type:'error',message:'That account cannot be appointed.'}; return res.redirect('/admin/ambassadors'); }
  if (await AmbassadorTerm.exists({ user:user._id, status:'active' })) { req.session.flash={type:'error',message:'This user already has an active ambassador appointment.'}; return res.redirect('/admin/ambassadors'); }
  await AmbassadorTerm.create({ user:user._id, userName:user.name, roleTitle:String(req.body.roleTitle || 'CrowdWide Brand Ambassador').trim().slice(0,100), startedAt: new Date() });
  req.session.flash={type:'success',message:`${user.name} was appointed as a brand ambassador.`};
  res.redirect('/admin/ambassadors');
};

exports.finish = async (req,res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.redirect('/admin/ambassadors');
  const term = await AmbassadorTerm.findOne({ _id:req.params.id, status:'active' });
  if (!term) { req.session.flash={type:'error',message:'Active appointment not found.'}; return res.redirect('/admin/ambassadors'); }
  term.status='completed'; term.endedAt=new Date(); await term.save();
  req.session.flash={type:'success',message:'Appointment marked completed. You can now issue its certificate.'};
  res.redirect('/admin/ambassadors');
};

exports.issue = async (req,res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.redirect('/admin/ambassadors');
  const term = await AmbassadorTerm.findOne({ _id:req.params.id, status:'completed' });
  if (!term) { req.session.flash={type:'error',message:'Only completed appointments can receive a certificate.'}; return res.redirect('/admin/ambassadors'); }
  if (term.certificate) { req.session.flash={type:'error',message:'A certificate has already been issued for this appointment.'}; return res.redirect('/admin/ambassadors'); }
  const cert = await Certificate.create({ certificateNumber:issueNumber(), verificationCode:verifyCode(), recipientName:term.userName, recipientUser:term.user, roleTitle:term.roleTitle, appointedAt:term.startedAt, completedAt:term.endedAt, issuerName:'Puneet Kumar', issuerTitle:'Founder, CrowdWide', issuedBy:req.roleUser._id });
  term.certificate=cert._id; await term.save();
  req.session.flash={type:'success',message:`Certificate ${cert.certificateNumber} issued.`};
  res.redirect('/admin/ambassadors');
};

exports.verifyPage = async (req,res) => res.render('pages/certificate-verify', { title:'Verify a CrowdWide certificate', pagePath:'/certificates/verify', noIndex:false, certificate:null, searched:false, csrfToken:req.csrfToken() });
exports.verify = async (req,res) => {
  const code=String(req.body.code || req.params.code || '').trim().toUpperCase();
  const certificate=code ? await Certificate.findOne({ $or:[{verificationCode:code},{certificateNumber:code}] }).lean() : null;
  res.render('pages/certificate-verify',{title:'Certificate verification',pagePath:'/certificates/verify',noIndex:false,certificate,searched:true,csrfToken:req.csrfToken()});
};
exports.download = async (req,res) => {
  const cert=await Certificate.findOne({verificationCode:String(req.params.code).toUpperCase()}).lean();
  if(!cert) return res.status(404).send('Certificate not found.');
  const origin=`${req.protocol}://${req.get('host')}`;
  const svg=certificateSvg(cert,origin);
  if(req.params.format==='png') {
    const png=await sharp(Buffer.from(svg)).png().toBuffer();
    res.type('png').set('Content-Disposition',`attachment; filename="${cert.certificateNumber}.png"`).send(png); return;
  }
  const duration=Math.max(0,Math.floor((new Date(cert.completedAt)-new Date(cert.appointedAt))/86400000));
  const lines=['CROWDWIDE — CERTIFICATE OF PARTICIPATION',`Presented to: ${cert.recipientName}`,`Role: ${cert.roleTitle}`,`Appointment: ${date(cert.appointedAt)} | Completion: ${date(cert.completedAt)}`,`Duration: ${duration} days | Issue: ${cert.certificateNumber}`,`Issued by ${cert.issuerName}, ${cert.issuerTitle} | Verify: ${origin}/certificates/verify/${cert.verificationCode}`];
  res.type('application/pdf').set('Content-Disposition',`attachment; filename="${cert.certificateNumber}.pdf"`).send(makePdf(lines));
};
