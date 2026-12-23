// Smooth scrolling for in-page navigation links
document.addEventListener('DOMContentLoaded', function() {
    const navLinks = document.querySelectorAll('.nav-links a');
    
    navLinks.forEach(link => {
        link.addEventListener('click', function(e) {
            const targetId = this.getAttribute('href');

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