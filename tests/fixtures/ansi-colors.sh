#!/bin/bash
# Test ANSI color rendering — 16 colors + bold + underline
echo -e "\e[31mRed\e[0m \e[32mGreen\e[0m \e[33mYellow\e[0m \e[34mBlue\e[0m \e[35mMagenta\e[0m \e[36mCyan\e[0m"
echo -e "\e[1;31mBold Red\e[0m \e[1;32mBold Green\e[0m \e[1;34mBold Blue\e[0m"
echo -e "\e[4;31mUnderline Red\e[0m \e[3;33mItalic Yellow\e[0m"
echo -e "\e[41m White on Red \e[0m \e[42m White on Green \e[0m \e[44m White on Blue \e[0m"
echo -e "\e[38;5;208mExtended color 208 (orange)\e[0m"
echo -e "\e[38;2;255;100;50mTruecolor RGB(255,100,50)\e[0m"
echo "Plain text after colors"
