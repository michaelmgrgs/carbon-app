const express = require('express');
const router = express.Router();
const multer = require('multer');
const pool = require('../../db');
const { authenticate, checkRole } = require('../../components/authMiddleware/authMiddleware');
const { sendPushToAll } = require('../services/pushNotifications');
const {
  importImageFromUrl, saveUploadedImage, repairOldNewsImages, mediaUrlFor, newsColumnsReady, imagesOf,
} = require('../services/newsImages');

// Photos are kept in the database (see services/newsImages.js); the server's disk
// is wiped on every deploy, which is how older news photos went missing.
repairOldNewsImages().catch((err) => console.error('News photo repair failed:', err));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files are allowed'));
    cb(null, true);
  },
});

const superadminOnly = [authenticate, checkRole(['superadmin'])];

const MAX_PHOTOS = 10; // same as an Instagram carousel
const uploadPhotos = upload.array('imageFiles', MAX_PHOTOS);

// New photos in this request, in order: uploaded files, then pasted links (one per
// line). Throws a readable error for bad links.
async function photosFromRequest(req) {
  const urls = [];
  for (const file of req.files || []) urls.push(mediaUrlFor(await saveUploadedImage(file)));
  const links = String(req.body.imageUrl || '').split(/\s+/).map((l) => l.trim()).filter(Boolean);
  for (const link of links) urls.push(mediaUrlFor(await importImageFromUrl(link)));
  return urls;
}

function uploadErrorMessage(err) {
  if (err && err.code === 'LIMIT_UNEXPECTED_FILE') return `A post can have up to ${MAX_PHOTOS} photos.`;
  if (err && err.code === 'LIMIT_FILE_SIZE') return 'Each photo must be under 8 MB.';
  return err.message;
}

// GET /news-admin — the "Post an Update" form + all posts
router.get('/', superadminOnly, async (req, res) => {
  await newsColumnsReady;
  const result = await pool.query(
    'SELECT id, title, image_url, image_urls, branch_name, is_pinned, created_at FROM news ORDER BY created_at DESC LIMIT 200'
  );
  const recentNews = result.rows.map((n) => ({ ...n, images: imagesOf(n) }));
  res.render('news/post', { item: null, recentNews, success: req.query.success, error: req.query.error, MAX_PHOTOS });
});

// GET /news-admin/:id/edit — same form, filled in with an existing post
router.get('/:id/edit', superadminOnly, async (req, res) => {
  await newsColumnsReady;
  const result = await pool.query('SELECT * FROM news WHERE id = $1', [req.params.id]);
  if (result.rows.length === 0) return res.redirect('/news-admin?error=' + encodeURIComponent('That update no longer exists.'));
  const item = { ...result.rows[0], images: imagesOf(result.rows[0]) };
  res.render('news/post', { item, recentNews: [], success: null, error: req.query.error, MAX_PHOTOS });
});

// POST /news-admin/:id — save edits. Doesn't re-send a push notification.
router.post('/:id', superadminOnly, (req, res) => {
  uploadPhotos(req, res, async (uploadErr) => {
    const editUrl = `/news-admin/${req.params.id}/edit`;
    if (uploadErr) return res.redirect(editUrl + '?error=' + encodeURIComponent(uploadErrorMessage(uploadErr)));

    const { title, body, branchName, isPinned } = req.body;
    if (!title || !body) return res.redirect(editUrl + '?error=' + encodeURIComponent('Title and message are required'));

    try {
      await newsColumnsReady;
      const current = await pool.query('SELECT image_url, image_urls FROM news WHERE id = $1', [req.params.id]);
      if (current.rows.length === 0) return res.redirect('/news-admin?error=' + encodeURIComponent('That update no longer exists.'));

      // Kept photos come back in the order staff arranged them; ticked ones are dropped.
      const existing = imagesOf(current.rows[0]);
      const order = [].concat(req.body.keepImage || []).map(String);
      const remove = new Set([].concat(req.body.removeImageUrl || []).map(String));
      let images = order.filter((u) => existing.includes(u) && !remove.has(u));
      let added;
      try {
        added = await photosFromRequest(req);
      } catch (photoErr) {
        return res.redirect(editUrl + '?error=' + encodeURIComponent(photoErr.message));
      }
      images = images.concat(added);
      if (images.length > MAX_PHOTOS) {
        return res.redirect(editUrl + '?error=' + encodeURIComponent(`A post can have up to ${MAX_PHOTOS} photos. Remove some first.`));
      }

      await pool.query(
        `UPDATE news SET title = $1, body = $2, image_url = $3, image_urls = $4, branch_name = $5, is_pinned = $6 WHERE id = $7`,
        [title, body, images[0] || null, JSON.stringify(images), branchName || null, isPinned === 'on', req.params.id]
      );
      res.redirect('/news-admin?success=updated');
    } catch (err) {
      console.error('Error updating news:', err);
      res.redirect(editUrl + '?error=' + encodeURIComponent('Something went wrong saving the update.'));
    }
  });
});

// POST /news-admin/:id/delete
router.post('/:id/delete', superadminOnly, async (req, res) => {
  try {
    await pool.query('DELETE FROM news WHERE id = $1', [req.params.id]);
    res.redirect('/news-admin?success=deleted');
  } catch (err) {
    console.error('Error deleting news:', err);
    res.redirect('/news-admin?error=' + encodeURIComponent('Something went wrong deleting the update.'));
  }
});

// POST /news-admin — create a news post. Accepts either an uploaded photo
// (preferred) or a pasted image URL — whichever is provided is used;
// an uploaded file always takes priority if both are given.
router.post('/', superadminOnly, (req, res) => {
  uploadPhotos(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.redirect('/news-admin?error=' + encodeURIComponent(uploadErrorMessage(uploadErr)));
    }

    const { title, body, branchName, isPinned, sendPush } = req.body;
    if (!title || !body) {
      return res.redirect('/news-admin?error=' + encodeURIComponent('Title and message are required'));
    }

    let images = [];
    try {
      images = await photosFromRequest(req);
    } catch (photoErr) {
      return res.redirect('/news-admin?error=' + encodeURIComponent(photoErr.message));
    }

    try {
      await newsColumnsReady;
      const inserted = await pool.query(
        `INSERT INTO news (title, body, image_url, image_urls, branch_name, is_pinned, send_push)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [title, body, images[0] || null, JSON.stringify(images), branchName || null, isPinned === 'on', sendPush === 'on']
      );

      if (sendPush === 'on') {
        sendPushToAll({ title, body, branchName: branchName || null, data: { type: 'news', newsId: inserted.rows[0].id } }).catch((e) => console.error('Push error:', e));
      }

      res.redirect('/news-admin?success=1');
    } catch (err) {
      console.error('Error posting news:', err);
      res.redirect('/news-admin?error=' + encodeURIComponent('Something went wrong saving the update.'));
    }
  });
});

module.exports = router;
