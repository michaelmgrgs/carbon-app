require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const session = require('express-session');
const path = require('path');
const { body, validationResult } = require('express-validator');


const RegistrationComponent = require('./components/registration/registration');
const LoginComponent = require('./components/login/login');
const ProfileComponent = require('./components/profile/profile');
const logoutComponent = require('./components/logout/logout');
const CreatePackageComponent = require('./components/packages/createPackage');
const packagesComponent = require('./components/packages/packages');
const homeComponent = require('./components/home/home');
const subscriptionComponent = require('./components/subscriptions/subscriptions');
const attendanceComponent = require('./components/attendance/attendance');
const usersListingComponent = require('./components/users/listingUsers');
const dashboardComponent = require('./components/reports/dashboard');
const inactiveMembersComponent = require('./components/reports/inactiveMembers');
const neverSubscribedComponent = require('./components/reports/neverSubscribed');
const attendanceDetailsComponent = require('./components/attendance/attendanceDetails');
const editUserPackageComponent = require('./components/users/editUserPackage');
const financeComponent = require('./components/finance/finance');
const coachesComponent = require('./components/coaches/coaches');
const coachClassesComponent = require('./components/coaches/classes');
const coachAttendanceComponent = require('./components/coaches/attendance');
const coachPaymentsComponent = require('./components/coaches/payments');
const classesScheduleComponent = require('./components/classesSchedule/schedule');

// Mobile App
const cors = require('cors');
const mobileApiRouter = require('./mobile-api');
const attendanceDeskRouter = require('./mobile-api/routes/attendanceDesk');
const scheduler = require('./mobile-api/jobs/scheduler');
const adminToolsRouter = require('./mobile-api/routes/adminTools');
const packageRequestsAdminRouter = require('./mobile-api/routes/packageRequestsAdmin');
const mobileHubRouter = require('./mobile-api/routes/mobileHub');
const newsAdminRouter = require('./mobile-api/routes/newsAdmin');

const app = express();
const PORT = process.env.PORT || 3000;

// carbonegypt.com is the public website (website/ folder) plus the unlisted Instagram
// links page at /IGLinks. The admin, API and everything else stay on the DigitalOcean
// address only: no other backend path answers on this domain.
const PUBLIC_DOMAIN = /(^|\.)carbonegypt\.com$/i;
const LINKS_PAGE_IMAGES = new Set(['/images/carbon-wordmark-white.png', '/images/links-hero.jpg', '/images/carbon-logo.png']);
const websiteDir = path.join(__dirname, 'website');
const serveWebsite = express.static(websiteDir, { index: 'index.html', extensions: ['html'], redirect: false, maxAge: '1h' });
app.use((req, res, next) => {
  if (!PUBLIC_DOMAIN.test(req.hostname || '')) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  const p = req.path.toLowerCase().replace(/\/+$/, '') || '/';
  if (p === '/iglinks' || LINKS_PAGE_IMAGES.has(p)) return next();
  serveWebsite(req, res, () => res.status(404).sendFile(path.join(websiteDir, '404.html')));
});

app.use(bodyParser.urlencoded({ extended: true }));

// Use the express-session middleware
app.use(
  session({
    secret: 'a2f8bc47678b96d926a4df9eddf7311d01ab3e0190497d1c4c93e1bb733ffdc5', // secret key
    resave: true,
    saveUninitialized: true,
    // Other websites can't trigger admin actions using a logged-in staff browser
    cookie: { sameSite: 'lax' },
  })
);


// Middleware
app.set('view engine', 'ejs');
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/styles', express.static(path.join(__dirname, 'styles')));
app.use('/node_modules', express.static(path.join(__dirname, 'node_modules')));
app.use('/images', express.static(path.join(__dirname, 'images')));
// Serve the React build
app.use(express.static(path.join(__dirname, 'client/build')));
app.use(
    body().customSanitizer((value, { req }) => {
      // Add any custom sanitization logic here if needed
      return value;
    })
  );
app.use(
    body().custom((value, { req }) => {
      // Add any custom validation logic here if needed
      return true; // For example, return true if the validation is successful
    })
);

// Define route handler for the root URL
app.get('/', (req, res) => {
  res.redirect('/login');
});

// Page Paymob's checkout returns to after paying (shown inside the app)
app.use('/payments', require('./mobile-api/routes/paymentReturn'));

// Package/class photos for the mobile app (public, cached)
app.use('/media', require('./mobile-api/routes/media'));

// Public pages linked from the App Store / Google Play listings (no login)
const legalPageData = { contactEmail: process.env.SUPPORT_EMAIL || '', lastUpdated: 'December 13, 2026' };
app.get('/privacy', (req, res) => res.render('legal/privacy', legalPageData));
app.get('/support', (req, res) => res.render('legal/support', legalPageData));
app.get('/refunds', (req, res) => res.render('legal/refunds', { ...legalPageData, lastUpdated: 'December 22, 2026' }));
app.get('/terms', (req, res) => res.render('legal/terms', { ...legalPageData, lastUpdated: 'November 25, 2026' }));

// Instagram link-in-bio page (public, no login); paths are not case-sensitive, so /iglinks works too
app.get('/IGLinks', (req, res) => res.render('links'));

// Routes
app.use('/registration', RegistrationComponent);
app.use('/login', LoginComponent);
app.use('/profile', ProfileComponent);
app.use('/logout', logoutComponent);
app.use('/packages', CreatePackageComponent);
app.use('/packages', packagesComponent);
app.use('/home', homeComponent);
app.use('/subscriptions', subscriptionComponent);
app.use('/attendance', attendanceComponent);
app.use('/users/listing', usersListingComponent);
app.use('/reports/dashboard', dashboardComponent);
app.use('/reports/inactiveMembers', inactiveMembersComponent);
app.use('/reports/neverSubscribed', neverSubscribedComponent);
app.use('/attendanceDetails', attendanceDetailsComponent);
app.use('/users/editPackage', editUserPackageComponent);
app.use('/finance', financeComponent);
app.use('/coaches', coachesComponent);
app.use('/coaches/classes', coachClassesComponent);
app.use('/coaches/attendance', coachAttendanceComponent);
app.use('/coaches/payments', coachPaymentsComponent);
app.use('/pt-clients', require('./components/coaches/ptClients'));
app.use('/classesSchedule/schedule', classesScheduleComponent);

//Mobile App
app.use('/api/mobile', mobileApiRouter);
app.use('/attendance/desk', attendanceDeskRouter);
app.use('/api/mobile', cors());
app.use('/admin-tools', adminToolsRouter);
app.use('/package-requests', packageRequestsAdminRouter);
app.use('/mobile-hub', mobileHubRouter);
app.use('/news-admin', newsAdminRouter); 
app.use('/content-admin', require('./mobile-api/routes/contentAdmin'));

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).send('Something went wrong!');
});

// Middleware to store current route information
app.use((req, res, next) => {
  res.locals.currentRoute = req.originalUrl;
  next();
});

//Mobile App
scheduler.start();

// Start the server
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
