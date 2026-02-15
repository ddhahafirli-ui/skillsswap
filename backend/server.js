// server.js - SkillsSwap Backend (FIXED VERSION)

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-this';

// ================= MIDDLEWARE =================
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ================= DB CONNECTION =================
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/skillsswap')
  .then(() => console.log('MongoDB connected'))
  .catch(err => console.error('MongoDB error:', err));

// ================= SCHEMAS =================
const userSchema = new mongoose.Schema({
  name: String,
  email: { type: String, unique: true },
  role: { type: String, enum: ['learner', 'mentor', 'admin'] },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },

  // learner
  skillToLearn: String,
  learningLevel: String,

  // mentor
  skillsKnown: [String],
  experience: String,
  availability: String,

  rating: { type: Number, default: 0 },
  reviews: { type: Number, default: 0 },

  // gamification
  points: { type: Number, default: 0 },
  level: { type: Number, default: 1 },
  badges: {
    type: [{
      name: String,
      desc: String,
      earnedAt: Date
    }],
    default: []
  },
  reportCount: { type: Number, default: 0 },
  blocked: { type: Boolean, default: false },
  warningMessage: { type: String, default: '' },
  warningAt: { type: Date, default: null },
  sessionsAttended: { type: Number, default: 0 },
  sessionsCompleted: { type: Number, default: 0 },
  learnersAccepted: { type: Number, default: 0 }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);

const requestSchema = new mongoose.Schema({
  fromId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  toId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' }
}, { timestamps: true });

const Request = mongoose.model('Request', requestSchema);

const messageSchema = new mongoose.Schema({
  fromId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  toId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  message: { type: String, default: '' },
  fileUrl: String,
  fileName: String,
  fileType: String,
  timestamp: { type: Date, default: Date.now }
});

const Message = mongoose.model('Message', messageSchema);

const reviewSchema = new mongoose.Schema({
  mentorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reviewerName: { type: String, required: true },
  rating: { type: Number, required: true },
  comment: { type: String, default: '' }
}, { timestamps: true });

const Review = mongoose.model('Review', reviewSchema);

const sessionSchema = new mongoose.Schema({
  requestId: { type: mongoose.Schema.Types.ObjectId, ref: 'Request', required: true },
  learnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  mentorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

const Session = mongoose.model('Session', sessionSchema);

const scheduleSchema = new mongoose.Schema({
  mentorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  learnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  title: { type: String, default: 'Session' },
  date: { type: Date, required: true },
  time: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'confirmed', 'cancelled'], default: 'pending' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

const Schedule = mongoose.model('Schedule', scheduleSchema);

const reportSchema = new mongoose.Schema({
  reporterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reportedUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  reason: { type: String, default: '' },
  status: { type: String, enum: ['open', 'reviewed'], default: 'open' }
}, { timestamps: true });

const Report = mongoose.model('Report', reportSchema);

// ================= GAMIFICATION HELPERS =================
const BADGE_META = {
  'Active Learner': 'Attended 5 sessions',
  'Rising Mentor': 'Accepted 3 learners',
  'Top Mentor': 'Completed 5 sessions'
};

function normalizeBadges(badges) {
  if (!Array.isArray(badges)) return [];
  return badges.map(b => {
    if (typeof b === 'string') {
      return { name: b, desc: BADGE_META[b] || '', earnedAt: null };
    }
    return {
      name: b.name,
      desc: b.desc || BADGE_META[b.name] || '',
      earnedAt: b.earnedAt || null
    };
  });
}

function addBadgeIfMissing(user, name) {
  const existing = (user.badges || []).find(b => b.name === name);
  if (!existing) {
    user.badges.push({
      name,
      desc: BADGE_META[name] || '',
      earnedAt: new Date()
    });
  }
}

function computeLearnerGamification(user) {
  const sessions = user.sessionsAttended || 0;
  const points = (sessions * 10) + (sessions >= 5 ? 50 : 0) + (sessions >= 10 ? 100 : 0);
  const level = sessions >= 10 ? 2 : 1;
  const targetBadges = [];
  if (sessions >= 5) targetBadges.push('Active Learner');
  return { points, level, targetBadges };
}

function computeMentorGamification(user) {
  const sessions = user.sessionsCompleted || 0;
  const accepts = user.learnersAccepted || 0;
  const points = (sessions * 10) + (sessions >= 5 ? 50 : 0) + (sessions >= 10 ? 100 : 0);
  const level = sessions >= 10 ? 2 : 1;
  const targetBadges = [];
  if (accepts >= 3) targetBadges.push('Rising Mentor');
  if (sessions >= 5) targetBadges.push('Top Mentor');
  return { points, level, targetBadges };
}

// ================= FILE UPLOAD =================
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    cb(null, `${unique}_${safeName}`);
  }
});
const upload = multer({ storage });

// ================= SOCKET.IO =================
io.on('connection', (socket) => {
  socket.on('register', ({ userId }) => {
    if (!userId) return;
    socket.data.userId = userId;
    socket.join(String(userId));
  });

  socket.on('call:offer', ({ to, from, offer, type }) => {
    if (!to || !from || !offer) return;
    io.to(String(to)).emit('call:offer', { from, offer, type });
  });

  socket.on('call:answer', ({ to, from, answer }) => {
    if (!to || !from || !answer) return;
    io.to(String(to)).emit('call:answer', { from, answer });
  });

  socket.on('call:ice', ({ to, from, candidate }) => {
    if (!to || !from || !candidate) return;
    io.to(String(to)).emit('call:ice', { from, candidate });
  });

  socket.on('call:end', ({ to, from }) => {
    if (!to || !from) return;
    io.to(String(to)).emit('call:end', { from });
  });
});

// ================= AUTH MIDDLEWARE =================
const auth = (roles = []) => {
  return async (req, res, next) => {
    try {
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) return res.json({ success: false, message: 'No token' });

      const decoded = jwt.verify(token, JWT_SECRET);
      const user = await User.findById(decoded.id);

      if (!user) return res.json({ success: false, message: 'User not found' });
      if (user.blocked) return res.json({ success: false, message: 'Account blocked by admin' });
      if (roles.length && !roles.includes(user.role))
        return res.json({ success: false, message: 'Access denied' });

      req.user = user;
      next();
    } catch {
      res.json({ success: false, message: 'Invalid token' });
    }
  };
};

// ================= ROUTES =================

// ---------- REGISTER LEARNER ----------
app.post('/api/users/learner', async (req, res) => {
  try {
    const { name, email, skillToLearn, learningLevel } = req.body;

    const user = new User({
      name,
      email: email.toLowerCase(),
      role: 'learner',
      skillToLearn,
      learningLevel
    });

    await user.save();
    res.json({ success: true, message: 'Learner registered. Await approval.' });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- REGISTER MENTOR ----------
app.post('/api/users/mentor', async (req, res) => {
  try {
    const { name, email, skillsKnown, experience, availability } = req.body;

    const skillsArray = Array.isArray(skillsKnown)
      ? skillsKnown
      : String(skillsKnown || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);

    const user = new User({
      name,
      email: email.toLowerCase(),
      role: 'mentor',
      skillsKnown: skillsArray,
      experience,
      availability
    });

    await user.save();
    res.json({ success: true, message: 'Mentor registered. Await approval.' });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- LOGIN LEARNER ----------
app.post('/api/users/learner/login', async (req, res) => {
  const email = req.body.email.trim().toLowerCase();

  const user = await User.findOne({ email });

  if (!user) {
    return res.json({ success: false, message: 'Learner not found' });
  }

  if (user.role !== 'learner') {
    return res.json({ success: false, message: 'Not a learner account' });
  }

  if (user.blocked) {
    return res.json({ success: false, message: 'Account blocked by admin' });
  }

  if (user.status !== 'approved') {
    return res.json({ success: false, message: 'Learner not approved' });
  }

  const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '7d' });

  res.json({
    success: true,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      skillToLearn: user.skillToLearn,
      learningLevel: user.learningLevel,
      points: user.points,
      level: user.level,
      badges: normalizeBadges(user.badges || []),
      reportCount: user.reportCount || 0,
      warningMessage: user.warningMessage || '',
      sessionsAttended: user.sessionsAttended,
      token
    }
  });
});

// ---------- LOGIN MENTOR ----------
app.post('/api/users/mentor/login', async (req, res) => {
  const email = req.body.email.trim().toLowerCase(); // ⭐ IMPORTANT

  const user = await User.findOne({ email });

  if (!user) {
    return res.json({ success: false, message: 'Mentor not found' });
  }

  if (user.role !== 'mentor') {
    return res.json({ success: false, message: 'Not a mentor account' });
  }

  if (user.blocked) {
    return res.json({ success: false, message: 'Account blocked by admin' });
  }

  if (user.status !== 'approved') {
    return res.json({ success: false, message: 'Mentor not approved' });
  }

  const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '7d' });

  res.json({
    success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        skillsKnown: user.skillsKnown,
        experience: user.experience,
        availability: user.availability,
        rating: user.rating,
        reviews: user.reviews,
        points: user.points,
        level: user.level,
        badges: normalizeBadges(user.badges || []),
        reportCount: user.reportCount || 0,
        warningMessage: user.warningMessage || '',
        sessionsCompleted: user.sessionsCompleted,
        learnersAccepted: user.learnersAccepted,
        token
      }
    });
  });




// ---------- ADMIN LOGIN ----------
app.post('/api/admin/login', async (req, res) => {
  const { code } = req.body;
  if (code !== 'admin123')
    return res.json({ success: false, message: 'Invalid code' });

  let admin = await User.findOne({ role: 'admin' });
  if (!admin) {
    admin = await new User({
      name: 'Admin',
      email: 'admin@skillsswap.com',
      role: 'admin',
      status: 'approved'
    }).save();
  }

  const token = jwt.sign({ id: admin._id }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ success: true, admin: { id: admin._id, token } });
});

// ---------- GET USERS (ADMIN) ----------
app.get('/api/users', auth(['admin']), async (req, res) => {
  const users = await User.find({ role: { $ne: 'admin' } });
  res.json({ success: true, users });
});

// ---------- APPROVE / REJECT ----------
app.patch('/api/users/:id/status', auth(['admin']), async (req, res) => {
  const user = await User.findByIdAndUpdate(
    req.params.id,
    { status: req.body.status },
    { new: true }
  );
  res.json({ success: true, user });
});

// ---------- DELETE USER (ADMIN) ----------
app.delete('/api/users/:id', auth(['admin']), async (req, res) => {
  await User.findByIdAndDelete(req.params.id);
  res.json({ success: true });
});

// ---------- GET MENTORS ----------
app.get('/api/mentors', async (req, res) => {
  const mentors = await User.find({ role: 'mentor', status: 'approved' });
  const data = mentors.map(m => ({
    id: m._id,
    name: m.name,
    email: m.email,
    role: m.role,
    skillsKnown: Array.isArray(m.skillsKnown) ? m.skillsKnown.join(', ') : (m.skillsKnown || ''),
    experience: m.experience,
    availability: m.availability,
    rating: m.rating,
    reviews: m.reviews
  }));
  res.json({ success: true, mentors: data });
});

// ---------- UPDATE MENTOR RATING ----------
app.patch('/api/mentors/:id/rating', async (req, res) => {
  const { rating } = req.body;
  const user = await User.findById(req.params.id);
  if (!user || user.role !== 'mentor') {
    return res.json({ success: false, message: 'Mentor not found' });
  }

  const currentReviews = user.reviews || 0;
  const currentRating = user.rating || 0;
  const newReviews = currentReviews + 1;
  const newRating = ((currentRating * currentReviews) + Number(rating || 0)) / newReviews;

  user.reviews = newReviews;
  user.rating = Math.round(newRating * 10) / 10;
  await user.save();

  res.json({ success: true, mentor: { id: user._id, rating: user.rating, reviews: user.reviews } });
});

// ---------- ADD REVIEW ----------
app.post('/api/mentors/:id/reviews', auth(['learner']), async (req, res) => {
  try {
    const { rating, comment } = req.body;
    const mentorId = req.params.id;
    const mentor = await User.findById(mentorId);
    if (!mentor || mentor.role !== 'mentor') {
      return res.json({ success: false, message: 'Mentor not found' });
    }

    const rate = Number(rating);
    if (!rate || rate < 1 || rate > 5) {
      return res.json({ success: false, message: 'Invalid rating' });
    }

    await new Review({
      mentorId,
      reviewerId: req.user._id,
      reviewerName: req.user.name,
      rating: rate,
      comment: comment || ''
    }).save();

    const agg = await Review.aggregate([
      { $match: { mentorId: new mongoose.Types.ObjectId(mentorId) } },
      { $group: { _id: '$mentorId', avg: { $avg: '$rating' }, count: { $sum: 1 } } }
    ]);

    const avg = agg[0]?.avg || 0;
    const count = agg[0]?.count || 0;
    mentor.rating = Math.round(avg * 10) / 10;
    mentor.reviews = count;
    await mentor.save();

    res.json({ success: true, rating: mentor.rating, reviews: mentor.reviews });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- GET REVIEWS ----------
app.get('/api/mentors/:id/reviews', async (req, res) => {
  try {
    const mentorId = req.params.id;
    const reviews = await Review.find({ mentorId }).sort({ createdAt: -1 }).limit(50);
    res.json({ success: true, reviews });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- CREATE REQUEST ----------
app.post('/api/requests', async (req, res) => {
  try {
    const { fromId, toId } = req.body;
    if (!fromId || !toId) {
      return res.json({ success: false, message: 'Invalid request data' });
    }

    const existing = await Request.findOne({ fromId, toId, status: 'pending' });
    if (existing) {
      return res.json({ success: false, message: 'Request already pending' });
    }

    const request = await new Request({ fromId, toId }).save();
    res.json({ success: true, request });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- GET REQUESTS BY USER ----------
app.get('/api/requests/user/:userId', auth(['learner', 'mentor']), async (req, res) => {
  try {
    const { userId } = req.params;
    const role = req.query.role;

    const filter = role === 'mentor'
      ? { toId: userId }
      : { fromId: userId };

    const requests = await Request.find(filter)
      .populate('fromId')
      .populate('toId')
      .sort({ createdAt: -1 });

    const userSummary = (u) => {
      if (!u) return null;
      return {
        id: u._id,
        name: u.name,
        role: u.role,
        email: u.email,
        skillsKnown: Array.isArray(u.skillsKnown) ? u.skillsKnown.join(', ') : (u.skillsKnown || ''),
        experience: u.experience,
        availability: u.availability,
        skillToLearn: u.skillToLearn,
        learningLevel: u.learningLevel,
        rating: u.rating,
        reviews: u.reviews
      };
    };

    const data = requests.map(r => ({
      id: r._id,
      fromId: r.fromId?._id,
      toId: r.toId?._id,
      status: r.status,
      learnerId: userSummary(r.fromId),
      learnerDetails: userSummary(r.fromId),
      mentorDetails: userSummary(r.toId)
    }));

    res.json({ success: true, requests: data });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- UPDATE REQUEST STATUS ----------
app.patch('/api/requests/:id', auth(['mentor', 'learner']), async (req, res) => {
  try {
    const { status } = req.body;
    const existing = await Request.findById(req.params.id);
    if (!existing) return res.json({ success: false, message: 'Request not found' });

    const request = await Request.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true }
    );

  if (status === 'accepted' && existing.status !== 'accepted') {
    const mentor = await User.findById(existing.toId);
    if (mentor) {
      mentor.badges = normalizeBadges(mentor.badges);
      mentor.learnersAccepted = (mentor.learnersAccepted || 0) + 1;
      const g = computeMentorGamification(mentor);
      mentor.points = g.points;
      mentor.level = g.level;
      g.targetBadges.forEach(b => addBadgeIfMissing(mentor, b));
      await mentor.save();
      io.emit('badgewall:update', {
        id: mentor._id,
        name: mentor.name,
        role: mentor.role,
        points: mentor.points,
        level: mentor.level,
        badges: mentor.badges
      });
    }
  }
    res.json({ success: true, request });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- SEND MESSAGE ----------
app.post('/api/messages', async (req, res) => {
  try {
    const { fromId, toId, message, fileUrl, fileName, fileType } = req.body;
    if (!fromId || !toId) {
      return res.json({ success: false, message: 'Invalid message' });
    }
    if (!message && !fileUrl) {
      return res.json({ success: false, message: 'Empty message' });
    }
    const msg = await new Message({ fromId, toId, message, fileUrl, fileName, fileType }).save();
    res.json({ success: true, message: msg });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- UPLOAD FILE ----------
app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.json({ success: false, message: 'No file uploaded' });
  const url = `/uploads/${req.file.filename}`;
  res.json({
    success: true,
    url,
    fileName: req.file.originalname,
    fileType: req.file.mimetype
  });
});

// ---------- GET MESSAGES ----------
app.get('/api/messages/:userId1/:userId2', async (req, res) => {
  try {
    const { userId1, userId2 } = req.params;
    const messages = await Message.find({
      $or: [
        { fromId: userId1, toId: userId2 },
        { fromId: userId2, toId: userId1 }
      ]
    }).sort({ timestamp: 1 });

    res.json({ success: true, messages });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- COMPLETE SESSION ----------
app.post('/api/sessions/complete', auth(['learner', 'mentor']), async (req, res) => {
  try {
    const { requestId } = req.body;
    if (!requestId) return res.json({ success: false, message: 'Request id required' });

    const request = await Request.findById(requestId);
    if (!request || request.status !== 'accepted') {
      return res.json({ success: false, message: 'Invalid request' });
    }

    const session = await new Session({
      requestId,
      learnerId: request.fromId,
      mentorId: request.toId
    }).save();

    const learner = await User.findById(request.fromId);
    const mentor = await User.findById(request.toId);

    if (learner) {
      learner.badges = normalizeBadges(learner.badges);
      learner.sessionsAttended = (learner.sessionsAttended || 0) + 1;
      const g = computeLearnerGamification(learner);
      learner.points = g.points;
      learner.level = g.level;
      g.targetBadges.forEach(b => addBadgeIfMissing(learner, b));
      await learner.save();
      io.emit('badgewall:update', {
        id: learner._id,
        name: learner.name,
        role: learner.role,
        points: learner.points,
        level: learner.level,
        badges: learner.badges
      });
    }

    if (mentor) {
      mentor.badges = normalizeBadges(mentor.badges);
      mentor.sessionsCompleted = (mentor.sessionsCompleted || 0) + 1;
      const g = computeMentorGamification(mentor);
      mentor.points = g.points;
      mentor.level = g.level;
      g.targetBadges.forEach(b => addBadgeIfMissing(mentor, b));
      await mentor.save();
      io.emit('badgewall:update', {
        id: mentor._id,
        name: mentor.name,
        role: mentor.role,
        points: mentor.points,
        level: mentor.level,
        badges: mentor.badges
      });
    }

    res.json({
      success: true,
      session,
      learner: learner ? {
        id: learner._id,
        points: learner.points,
        level: learner.level,
        badges: learner.badges,
        sessionsAttended: learner.sessionsAttended
      } : null,
      mentor: mentor ? {
        id: mentor._id,
        points: mentor.points,
        level: mentor.level,
        badges: mentor.badges,
        sessionsCompleted: mentor.sessionsCompleted,
        learnersAccepted: mentor.learnersAccepted
      } : null
    });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- CREATE SCHEDULE ----------
app.post('/api/schedule', auth(['learner', 'mentor']), async (req, res) => {
  try {
    if (req.user.role !== 'mentor') {
      return res.json({ success: false, message: 'Only mentors can create schedules' });
    }
    const { mentorId, learnerId, title, date, time } = req.body;
    if (!mentorId || !learnerId || !date) {
      return res.json({ success: false, message: 'mentorId, learnerId and date are required' });
    }
    const schedule = await new Schedule({
      mentorId,
      learnerId,
      title: title || 'Session',
      date: new Date(date),
      time: time || '',
      createdBy: req.user._id
    }).save();
    res.json({ success: true, schedule });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- GET SCHEDULE BY USER ----------
app.get('/api/schedule/user/:userId', auth(['learner', 'mentor']), async (req, res) => {
  try {
    const { userId } = req.params;
    const items = await Schedule.find({
      $or: [{ mentorId: userId }, { learnerId: userId }]
    }).sort({ date: 1, time: 1 });
    res.json({ success: true, schedules: items });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- UPDATE SCHEDULE STATUS ----------
app.patch('/api/schedule/:id/status', auth(['learner', 'mentor']), async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'confirmed', 'cancelled'].includes(status)) {
      return res.json({ success: false, message: 'Invalid status' });
    }
    const schedule = await Schedule.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true }
    );
    res.json({ success: true, schedule });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- REPORT USER ----------
app.post('/api/reports', auth(['learner', 'mentor']), async (req, res) => {
  try {
    const { reportedUserId, reason } = req.body;
    if (!reportedUserId) {
      return res.json({ success: false, message: 'reportedUserId required' });
    }
    if (String(reportedUserId) === String(req.user._id)) {
      return res.json({ success: false, message: 'Cannot report yourself' });
    }

    const reportedUser = await User.findById(reportedUserId);
    if (!reportedUser) {
      return res.json({ success: false, message: 'User not found' });
    }

    await new Report({
      reporterId: req.user._id,
      reportedUserId,
      reason: reason || ''
    }).save();

    reportedUser.reportCount = (reportedUser.reportCount || 0) + 1;
    await reportedUser.save();

    res.json({
      success: true,
      reportCount: reportedUser.reportCount,
      message: 'Report submitted to admin.'
    });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- GET REPORTS (ADMIN) ----------
app.get('/api/reports', auth(['admin']), async (req, res) => {
  try {
    const reports = await Report.find()
      .populate('reporterId', 'name email role')
      .populate('reportedUserId', 'name email role reportCount blocked')
      .sort({ createdAt: -1 })
      .limit(100);
    res.json({ success: true, reports });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- ADMIN: ISSUE WARNING ----------
app.patch('/api/admin/users/:id/warn', auth(['admin']), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.json({ success: false, message: 'User not found' });

    user.warningMessage = 'Warning: Your account has been reported. If another report is received, your ID will be blocked.';
    user.warningAt = new Date();
    await user.save();

    res.json({ success: true, user });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- ADMIN: BLOCK USER ----------
app.patch('/api/admin/users/:id/block', auth(['admin']), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.json({ success: false, message: 'User not found' });
    if ((user.reportCount || 0) < 2) {
      return res.json({ success: false, message: 'Need at least 2 reports to block' });
    }
    user.blocked = true;
    await user.save();
    res.json({ success: true, user });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- ADMIN: UNBLOCK USER ----------
app.patch('/api/admin/users/:id/unblock', auth(['admin']), async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { blocked: false },
      { new: true }
    );
    if (!user) return res.json({ success: false, message: 'User not found' });
    res.json({ success: true, user });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});


// ---------- LEADERBOARD ----------
app.get('/api/leaderboard', async (req, res) => {
  try {
    const learners = await User.find({ role: 'learner' })
      .sort({ points: -1 })
      .limit(10)
      .select('name points level badges');
    const mentors = await User.find({ role: 'mentor' })
      .sort({ points: -1 })
      .limit(10)
      .select('name points level badges rating reviews');
    res.json({ success: true, learners, mentors });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ---------- BADGE WALL ----------
app.get('/api/badgewall', async (req, res) => {
  try {
    const users = await User.find({ role: { $ne: 'admin' } })
      .sort({ points: -1 })
      .select('name role points level badges');
    const data = users.map(u => ({
      id: u._id,
      name: u.name,
      role: u.role,
      points: u.points || 0,
      level: u.level || 1,
      badges: normalizeBadges(u.badges || [])
    }));
    res.json({ success: true, users: data });
  } catch (e) {
    res.json({ success: false, message: e.message });
  }
});

// ================= START SERVER =================
server.listen(PORT, () => {
  console.log(`SkillsSwap API running on http://localhost:${PORT}`);
});
