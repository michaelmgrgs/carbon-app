// authMiddleware.js

// Signed in = the session holds a real user row (set by the login page).
const isLoggedIn = (req) => Boolean(req.session && req.session.user && req.session.user.id);

const authenticate = (req, res, next) => {
    if (isLoggedIn(req)) return next();

    // Pages go to the login screen and come back afterwards. Actions (save, delete,
    // sell...) are refused: they can't be replayed after logging in.
    if (req.method === 'GET') {
        // Only real pages: open tabs also ask for data in the background (live feed,
        // lists), and coming back to one of those would show raw text.
        if ((req.get('accept') || '').includes('text/html')) req.session.targetUrl = req.originalUrl;
        return res.redirect('/login');
    }
    return res.status(401).send('Please log in again. <a href="/login">Log in</a>');
};


const checkRole = (requiredRoles) => {
    return (req, res, next) => {
        if (!isLoggedIn(req)) {
            return res.status(403).send('Unauthorized');
        }

        // Check if the user has any of the required roles or is a superadmin
        const { role } = req.session.user;
        if (!requiredRoles.includes(role) && role !== 'superadmin') {
            return res.status(403).send('Unauthorized');
        }

        res.locals.staffRole = role; // lets shared views (e.g. mobileHub/backLink) adapt to the role
        next();
    };
};


module.exports = { authenticate, checkRole };
