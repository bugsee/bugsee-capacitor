#
# Provide the path to your "www" folder as an
# argument to this script
#

plugman install --platform ios --project $1 --plugin ./dist
plugman install --platform android --project $1 --plugin ./dist