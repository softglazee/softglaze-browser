-- Social Publisher: which Instagram connection an account uses (facebook = Facebook Login for Business with a Page
-- token, instagram = Instagram Login). NULL for every other platform and for rows made before this. Nothing else changes.
ALTER TABLE "SocialAccount" ADD COLUMN "variant" TEXT;
