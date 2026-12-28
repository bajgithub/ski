// Slide-over menu + smooth scrolling for in-page navigation links
document.addEventListener('DOMContentLoaded', function() {
    const menuToggle = document.getElementById('menu-toggle');
    const navMenu = document.getElementById('site-menu');
    const menuBackdrop = document.getElementById('menu-backdrop');

    // Open/close the slide-over menu
    function setMenu(open) {
        navMenu.classList.toggle('open', open);
        menuToggle.classList.toggle('open', open);
        menuBackdrop.classList.toggle('visible', open);
        menuToggle.setAttribute('aria-expanded', String(open));
        menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
        document.body.classList.toggle('menu-open', open);
    }

    menuToggle.addEventListener('click', function() {
        setMenu(!navMenu.classList.contains('open'));
    });

    menuBackdrop.addEventListener('click', function() {
        setMenu(false);
    });

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
            setMenu(false);
        }
    });

    const navLinks = document.querySelectorAll('.nav-links a');

    navLinks.forEach(link => {
        link.addEventListener('click', function(e) {
            const targetId = this.getAttribute('href');

            // Close the slide-over before doing anything else
            setMenu(false);

            // Only intercept same-page anchors (e.g. "#home");
            // let real page links like "pajarito.html" navigate.
            if (!targetId || !targetId.startsWith('#')) {
                return;
            }

            e.preventDefault();
            const targetSection = document.querySelector(targetId);

            if (targetSection) {
                targetSection.scrollIntoView({
                    behavior: 'smooth'
                });
            }
        });
    });
});