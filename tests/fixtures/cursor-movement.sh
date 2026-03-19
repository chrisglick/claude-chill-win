#!/bin/bash
# Test cursor movement and positioning
echo "Line 1: Start"
echo "Line 2: Normal"
echo "Line 3: Normal"
# Move cursor up 2 lines and overwrite
echo -ne "\e[2A"
echo -e "\e[KLine 2: OVERWRITTEN"
# Move to absolute position
echo -ne "\e[5;10H"
echo "Positioned at row 5, col 10"
# Move cursor down and write
echo -ne "\e[3B"
echo "Three lines below"
