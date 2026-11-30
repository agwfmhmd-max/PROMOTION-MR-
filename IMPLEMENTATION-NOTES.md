Repository source: https://github.com/agwfmhmd-max/PROMOTION-MR-/tree/main/central-platform
Working copy: /home/ubuntu/PROMOTION-MR-
Relevant app: public/site/index.html (single-file tenant UI and platform admin dashboard), src/lib/graduate-registration.ts and src/routes/api/public/graduate-registration-check.ts / graduate-signup.ts.
Existing registration masks use # as one digit and database trigger/RPC validation exists, but server-side check skipped the mask when graduate_roster_uploaded=true; this was corrected in src/lib/graduate-registration.ts and a final search_student guard was added to migration 20261130100000_platform_testimonials_and_category_visibility.sql.
New migration also adds per-category visibility settings show_category_a/show_category_b/show_category_c/show_category_d and platform_testimonials with scheduled visibility, public/admin RPCs, and platform_update_category_visibility.
